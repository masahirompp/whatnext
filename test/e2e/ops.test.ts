import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {afterEach, describe, expect, it} from 'vitest';
import {bg, Harness, sid, sleep, tty} from './harness.js';

// 操作(PRODUCT.md「操作」と「受け入れシナリオ」の新しいセッションの起動、停止と削除、外のアプリで開く)。

let h: Harness;
afterEach(() => h?.cleanup());

const panel = (s: string, title: RegExp) => {
  const ls = s.split('\n');
  const i = ls.findIndex(l => title.test(l));
  return i < 0
    ? []
    : ls.slice(
        i,
        ls.findIndex((l, j) => j > i && l === ''),
      );
};

/**
 * `n` の欄(`New session in:`)の先頭から `want.length` 行が `want` になるまで待つ。`whole` なら欄の全体を比べる。
 * 入力欄の行だけを待つと、候補の行がまだ前の形のことがある(ghq の候補は後から届く。入力欄は `zq█` なのに、絞り込む前の
 * 候補が残った画面を読んで落ちた。#373)。待ち切れなければ、最後の画面で expect して差分を出す。
 */
async function waitDirs(want: string[], opts: {whole?: boolean; timeout?: number} = {}): Promise<void> {
  const pick = (s: string) => {
    const p = panel(s, /New session in:/);
    return opts.whole ? p : p.slice(0, want.length);
  };
  const s = await h.waitFor(v => isDeepStrictEqual(pick(v), want), opts.timeout).catch(() => h.screen());
  expect(pick(s)).toEqual(want);
}

describe('新しいセッションの起動', () => {
  it('8・43: 候補を絞り込んで選ぶと起動して attach し、離脱すると一覧に出る。Other... の Esc で候補に戻る', async () => {
    h = new Harness();
    const app = h.repo('app');
    const other = h.mkdir('elsewhere');
    writeFileSync(join(h.dir, 'ghq.txt'), `${h.repo('ghq-repo')}\n`);
    h.agents([bg('a', {cwd: app, name: 'alpha'})]);
    await h.start({cwd: app});
    await h.keys('n');
    // ghq の候補は後から届く
    await waitDirs(
      ['New session in: █', '> app', '  ghq-repo', '  Other...', 'Type to filter · Enter start · Esc close'],
      {whole: true},
    );
    // 絞り込み
    await h.type('gr');
    await waitDirs(['New session in: gr█', '> ghq-repo', '  Other...']);
    // Other... は打った文字を引き継ぐ。存在しないパスと相対パスは断る
    await h.keys('Down', 'Enter');
    await h.waitFor(/Directory: gr█/);
    await h.keys('Enter');
    await h.waitFor(/Not a directory: gr/);
    for (let i = 0; i < 2; i++) await h.keys('BSpace');
    await h.type('/no/such/dir');
    await h.keys('Enter');
    await h.waitFor(/Not a directory: \/no\/such\/dir/);
    // Esc で候補の選択に戻る
    await h.keys('Escape');
    await h.waitFor(/New session in: █/);
    await h.keys('Down', 'Down', 'Enter');
    await h.waitFor(/Directory: █/);
    await h.type(other);
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to/);
    const bgCall = h.calls().find(c => c.args[0] === '--bg');
    expect(bgCall?.args).toEqual(expect.arrayContaining(['--bg', '--settings']));
    expect(bgCall?.args).not.toContain('--model');
    expect(bgCall?.cwd).toBe(other);
    await h.keys('C-q', 'C-l');
    // 見出しが先に描かれ、カーソルの行がまだのことがあるので、行まで待つ
    await h.waitFor(s => /── elsewhere/.test(s) && /^> \S+ +Question \(blocked\)/m.test(s));
  });

  it('8: 空のまま Enter を押すと起動したディレクトリで起動する。ghq がなくても候補は出る。起動中は一覧に戻らない', async () => {
    h = new Harness();
    const app = h.repo('app');
    h.conf({bgDelay: 2500});
    await h.start({cwd: app});
    await h.keys('n', 'Down', 'Enter');
    await h.waitFor(/Enter start \(empty: .*app\)/);
    await h.keys('Enter');
    const s = await h.waitFor(/Starting the session\.\.\. \d+s/);
    expect(s).toMatch(/Directory: .*app/);
    expect(s).not.toMatch(/Model:/);
    await h.waitFor(/fake claude attached/, 10000);
  });

  it('8: ghq の候補が後から届いても、カーソルは見ていた候補に残り、Enter でその場所に起動する', async () => {
    h = new Harness();
    const app = h.repo('app');
    const zxq = h.repo('zxq');
    writeFileSync(join(h.dir, 'ghq.txt'), `${h.repo('zq')}\n`);
    writeFileSync(join(h.dir, 'ghq-hold'), '');
    h.agents([bg('a', {cwd: zxq, name: 'alpha'})]);
    await h.start({cwd: app});
    await h.keys('n');
    await h.waitFor(/New session in:/);
    await h.type('zq');
    await waitDirs(['New session in: zq█', '> zxq', '  Other...']);
    // ghq の結果(よりよく当たる zq)が届くと、zq は上に入るが、カーソルは zxq に残る
    writeFileSync(join(h.dir, 'ghq-go'), '');
    await waitDirs(['New session in: zq█', '  zq', '> zxq', '  Other...'], {timeout: 10000});
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to/);
    expect(h.calls().find(c => c.args[0] === '--bg')?.cwd).toBe(zxq);
  });

  it('8: Other... に入っている間に ghq の候補が届いても、Esc で戻った候補に出る(#321)', async () => {
    h = new Harness();
    const app = h.repo('app');
    writeFileSync(join(h.dir, 'ghq.txt'), `${h.repo('ghq-repo')}\n`);
    writeFileSync(join(h.dir, 'ghq-hold'), '');
    await h.start({cwd: app});
    await h.keys('n');
    await waitDirs(['New session in: █', '> app', '  Other...']);
    await h.keys('Down', 'Enter');
    await h.waitFor(/Directory: █/);
    // 偽の ghq は 0.1 秒ごとに ghq-go を見る。届くまで待つ
    writeFileSync(join(h.dir, 'ghq-go'), '');
    await sleep(1500);
    await h.keys('Escape');
    await waitDirs(['New session in: █', '> app', '  ghq-repo', '  Other...']);
  });

  it('8: 一覧の n では、候補の先頭がカーソルのあるセッションのリポジトリ', async () => {
    h = new Harness();
    const app = h.repo('app');
    const lib = h.repo('lib');
    h.agents([bg('a', {cwd: app, name: 'alpha'}), bg('l', {cwd: lib, name: 'libby'})]);
    await h.start({cwd: app});
    await h.select('libby');
    await h.keys('n');
    await waitDirs(['New session in: █', '> lib', '  app']);
    // --json を読めずにエラーを出している間は、見えない行のリポジトリを先頭にしない
    await h.keys('Escape');
    h.conf({agentsFail: true});
    await h.keys('r');
    await h.waitFor(/Could not read claude agents --json/);
    await h.keys('n');
    await waitDirs(['New session in: █', '> app']);
  });

  it('8: 起動の出力から id を読めないときは、出力を残してキーを待つ', async () => {
    h = new Harness();
    h.conf({bgNoId: true});
    await h.start();
    await h.keys('n', 'Enter');
    await h.waitFor(/claude --bg did not start a session:\nsomething went wrong/);
    await h.keys('x');
    await h.waitFor(s => !/did not start/.test(s));
  });

  it('47: 信頼していないディレクトリでは信頼の確認を出し、信頼すると起動して attach する。断ると Not trusted', async () => {
    h = new Harness();
    const app = h.repo('app');
    const no = h.repo('nope');
    h.conf({untrusted: [app, no]});
    await h.start({cwd: app});
    await h.keys('n', 'Enter');
    await h.waitFor(/Do you trust the files in .*app\?/);
    await h.keys('y');
    await h.waitFor(/fake claude attached/, 10000);
    await h.keys('C-q', 'C-l');
    await h.waitFor(/SESSION/);
    await h.keys('n');
    await h.keys('Down', 'Enter');
    await h.type(no);
    await h.keys('Enter');
    await h.waitFor(/Do you trust the files in .*nope\?/);
    await h.keys('n');
    await h.waitFor(/Not trusted: .*nope/);
  });

  it('17: f の New session で起動した行が直後の --json に出なくても、現れた時点で結ぶ', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'impl'})]);
    h.conf({hideNew: true});
    await h.start();
    await h.keys('f', 'Enter', 'Enter');
    await h.waitFor(/fake claude attached/);
    await h.keys('C-q', 'C-l');
    await h.waitFor(/^> impl/m);
    const hidden = JSON.parse(h.file('hidden.json'));
    h.agents([...h.readAgents(), {...hidden, state: 'working', status: 'busy'}]);
    await h.refresh();
    expect(h.screen()).toMatch(/impl +Waiting/);
    expect(h.state().waits[sid('a')]).toEqual([hidden.sessionId]);
  });
});

describe('停止と削除', () => {
  it('9: Ctrl+X で止め、2秒以内にもう一度で消す。止めている間は Stopping...、消している間は Deleting...', async () => {
    h = new Harness();
    h.agents([
      bg('a', {name: 'alpha', state: 'working', status: 'busy', _fake: {rm: 'lock'}}),
      bg('b', {name: 'beta', state: 'working', status: 'busy'}),
    ]);
    await h.start();
    // 止めると行が Stopped になる。行は、止めたあとの更新(claude agents --json の読み直し)が終わってから変わる
    await h.select('beta');
    await h.keys('C-x');
    await h.waitFor(/beta +Stopped/);
    // 2回目を待ち受ける2秒は、止め終わって知らせを出した時点から数える。行が変わるのを待ってから押すと、更新が遅いときに
    // 2秒を使い切るので、知らせを見たらすぐに押す(行の確かめは上の beta で済ませた)
    await h.select('alpha');
    await h.keys('C-x');
    await h.waitFor(/Stopped alpha\. Press Ctrl\+X again within 2s to delete\./);
    await h.keys('C-x');
    // ロックで断られている間も Deleting... のまま待つ
    await h.waitFor(/alpha +Deleting\.\.\./);
    await h.waitDeleted('alpha', 15000);
    expect(h.calls().filter(c => c.args[0] === 'rm').length).toBe(3);
  });

  it('9: push していないコミットがあれば聞き、y で消す。未コミットの変更があれば断りの文言を出して残る', async () => {
    h = new Harness();
    h.agents([
      bg('a', {name: 'alpha', state: 'stopped', pid: undefined, status: undefined, _fake: {rm: 'unpushed'}}),
      bg('b', {name: 'beta', state: 'stopped', pid: undefined, status: undefined, _fake: {rm: 'uncommitted'}}),
    ]);
    await h.start();
    await h.select('alpha');
    await h.keys('C-x');
    await h.waitFor(/Press Ctrl\+X again/);
    await h.keys('C-x');
    await h.waitFor(/Discard 1 unpushed commit and delete session a0000000\? \[y\/N\]/);
    await h.keys('y');
    await h.waitDeleted('alpha');
    expect(h.calls().find(c => c.args.includes('--discard-unpushed'))?.args).toEqual([
      'rm',
      'a0000000',
      '--discard-unpushed',
      'abc1234@wt-a0000000',
    ]);
    await sleep(2100);
    await h.select('beta');
    await h.keys('C-x');
    await h.waitFor(/Press Ctrl\+X again/);
    await h.keys('C-x');
    await h.waitFor(s => /The worktree has uncommitted changes/.test(s) && /beta +Stopped/.test(s));
  });

  it('40: 止める操作が失敗すると、出力と2回目で削除できることを示す', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha', state: 'working', status: 'busy', _fake: {stopFails: true}})]);
    await h.start();
    await h.keys('C-x');
    await h.waitFor(/Stop failed: could not stop a0000000: daemon busy \(Ctrl\+X again to delete\)/);
    expect(h.screen()).not.toMatch(/Stopped alpha/);
    // 知らせが出ている間は、2秒を過ぎても2回目を削除として受け付ける
    await sleep(3000);
    await h.keys('C-x');
    await h.waitDeleted('alpha', 10000);
    expect(h.calls().filter(c => c.args[0] === 'stop').length).toBe(1);
    expect(h.calls().some(c => c.args[0] === 'rm')).toBe(true);
  });

  it('9: 待ち受け中に別のキーを押すと取り消す。Esc でも取り消す。一覧では ctrl+q を無視する', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha', state: 'stopped', pid: undefined, status: undefined}), bg('b', {name: 'beta'})]);
    await h.start();
    await h.select('alpha');
    await h.keys('C-x');
    await h.waitFor(/Press Ctrl\+X again/);
    await h.keys('Down', 'Up', 'C-x');
    await h.waitFor(/Press Ctrl\+X again/);
    expect(h.calls().some(c => c.args[0] === 'rm')).toBe(false);
    await h.keys('Escape', 'C-x');
    await h.waitFor(/Press Ctrl\+X again/);
    await h.keys('C-q', 'C-x');
    await h.waitDeleted('alpha');
  });

  it('9: 前に入ったセッションを消している間に別のセッションに入っても、消し終わったときに一覧に戻されない', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha', state: 'stopped', pid: undefined, status: undefined}), bg('b', {name: 'beta'})]);
    h.conf({attachExitOnRm: true});
    await h.start();
    await h.select('alpha');
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to a0000000/);
    await h.keys('C-q', 'C-l');
    await h.waitFor(/^> alpha/m);
    // 一覧に戻っても、alpha の claude の画面のセッションは裏で残っている
    expect(h.sessions()).toContain('a0000000');
    await h.keys('C-x');
    await h.waitFor(/Press Ctrl\+X again/);
    await h.keys('C-x');
    await h.waitFor(/alpha +Deleting\.\.\./);
    await h.keys('Down');
    await h.waitFor(/^> beta/m);
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to b0000000/);
    // beta に入った時点で、alpha はまだ消えていない(偽の rm は rm-go を待っている)
    expect(h.sessions()).toContain('a0000000');
    expect(h.readAgents().map(r => r.id)).toContain('a0000000');
    writeFileSync(join(h.dir, 'rm-go'), '');
    // alpha の claude attach が終わり、セッションが畳まれるまで待つ
    await h.until(
      'alpha の画面のセッションが消える',
      () => h.sessions().join(' '),
      v => !v.split(' ').includes('a0000000'),
      15000,
    );
    // 一覧は alpha の画面のセッションを畳んでから Deleted alpha. を出す。一覧の画面(whatnext の画面には映っていない)に
    // それが出るまで待ってから確かめる。固定の時間で待つと、負荷で消し終える前に確かめて通ってしまう(#383)
    await h.until(
      'Deleted alpha. on the list pane',
      () => h.innerQuiet('capture-pane', '-p', '-t', '=list:'),
      v => v.includes('Deleted alpha.'),
    );
    expect(h.clients().map(c => c.session)).toEqual(['b0000000']);
    expect(h.screen()).toMatch(/fake claude attached to b0000000/);
  });

  it('51: 選んでいる行が外で消えてカーソルが移った直後の Ctrl+X は受け付けない', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'}), bg('b', {name: 'beta', state: 'working', status: 'busy'})]);
    await h.start();
    await h.select('alpha');
    h.remove('alpha');
    await h.refresh();
    expect(h.screen()).toMatch(/^> beta/m);
    await h.keys('C-x');
    await h.waitFor(/Ctrl\+X ignored: alpha left the list and the selection moved\./);
    expect(h.calls().some(c => c.args[0] === 'stop')).toBe(false);
    await sleep(2100);
    await h.keys('C-x');
    await h.waitFor(/Stopped beta/);
  });
});

describe('attach している間のキー', () => {
  it('52・53: ctrl+q ctrl+e でメモの入力欄、ctrl+q ctrl+x で止め、続けて消す', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha', state: 'working', status: 'busy'}), bg('b', {name: 'beta'})]);
    await h.start();
    await h.select('alpha');
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to a0000000/);
    await h.keys('C-q', 'C-e');
    await h.waitFor(/Note for alpha: █/);
    await h.keys('Escape');
    await h.waitFor(s => !/Note for/.test(s));
    expect(h.screen()).toMatch(/^> alpha/m);
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to a0000000/);
    await h.keys('C-q', 'e');
    await h.waitFor(/Note for alpha:/);
    await h.type('n1');
    await h.keys('Enter');
    await h.waitFor(/↳ n1/);
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to a0000000/);
    await h.keys('C-q', 'C-x');
    await h.waitFor(/alpha +(Stopping\.\.\.|Stopped)/);
    await h.keys('C-q', 'C-x');
    await h.waitDeleted('alpha');
  });

  it('54・55: ctrl+q ctrl+n で候補の先頭がいたセッションのリポジトリ、ctrl+q ctrl+f でその行の待ち先のメニュー', async () => {
    h = new Harness();
    const app = h.repo('app');
    const lib = h.repo('lib');
    h.agents([bg('a', {cwd: app, name: 'alpha'}), bg('l', {cwd: lib, name: 'libby'})]);
    await h.start({cwd: app});
    await h.select('libby');
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to l0000000/);
    await h.keys('C-q', 'C-n');
    await waitDirs(['New session in: █', '> lib']);
    await h.keys('Escape');
    await h.waitFor(s2 => !/New session in/.test(s2) && /^> libby/m.test(s2));
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to l0000000/);
    await h.keys('C-q', 'C-f');
    await h.waitFor(/libby waits for:/);
    await h.keys('Escape');
    await h.waitFor(s2 => !/waits for/.test(s2));
  });

  it('14・48: v で選んだ行の場所を VS Code で開き、attach している間は ctrl+q ctrl+v と ctrl+q v で開く', async () => {
    h = new Harness();
    const app = h.repo('app');
    const plain = h.mkdir('plain');
    mkdirSync(join(app, 'sub'));
    h.agents([bg('a', {cwd: join(app, 'sub'), name: 'alpha'}), tty('q', {cwd: plain, name: 'poke'})]);
    await h.start();
    await h.select('alpha');
    await h.keys('v');
    await h.waitFor(/Opened .*app in VS Code\./);
    expect(h.file('open.log').trim()).toBe(`vscode://file${app}/?windowId=_blank`);
    await h.select('poke');
    await h.keys('v');
    await h.waitFor(/Opened .*plain in VS Code\./);
    await h.select('alpha');
    await h.keys('Enter');
    await h.waitFor(/fake claude attached/);
    await h.keys('C-q', 'C-v');
    await h.waitFor(/Opened .*app in VS Code\./);
    expect(h.screen()).toMatch(/fake claude attached/);
    await h.keys('C-q', 'v');
    await h.until(
      '4 lines in open.log',
      () => h.file('open.log').trim(),
      v => v.split('\n').length === 4,
    );
    // 4つ目のあとに余計に開いていないこと(#351)。一覧に戻ってから poke を開き、その行が届くまで待ってから数える。
    // 一覧は頼みごとを順に扱うので、ctrl+q v で余計に開くなら、あとで頼んだ poke より先に開き始めている。
    // 固定の時間で待つと、負荷で余計な1つが届く前に数えて通ってしまう(#383)
    const appUrl = `vscode://file${app}/?windowId=_blank`;
    const plainUrl = `vscode://file${plain}/?windowId=_blank`;
    await h.keys('C-q', 'C-l');
    await h.waitFor(/^> alpha/m);
    await h.select('poke');
    await h.keys('v');
    await h.until(
      `${plainUrl} twice in open.log`,
      () => h.file('open.log'),
      v => v.split('\n').filter(l => l === plainUrl).length === 2,
    );
    expect(h.file('open.log').trim().split('\n')).toEqual([appUrl, plainUrl, appUrl, appUrl, plainUrl]);
  });
});
