import {cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {bg, CLI, Harness, REPO, sleep} from './harness.js';

// 起動時と全体、Usage、更新(PRODUCT.md「全体」「更新」「Usage の表示」)。

let h: Harness;
afterEach(() => h?.cleanup());

describe('起動時と全体', () => {
  it('42: 知らないオプションは使い方を出して終了コード 2。--help は先頭のときだけ', async () => {
    h = new Harness();
    h.port = 15999;
    h.open('a', `${h.envLine()} node ${CLI} --nope`);
    await h.waitFor(/whatnext: unknown option --nope\nUsage: whatnext[\s\S]*\[exit 2\]/, 8000, 'a');
    h.open('b', `${h.envLine()} node ${CLI} workbench --help`);
    await h.waitFor(/unknown option --help[\s\S]*\[exit 2\]/, 8000, 'b');
    h.open('c', `${h.envLine()} node ${CLI} x --help`);
    await h.waitFor(/unknown option x[\s\S]*\[exit 2\]/, 8000, 'c');
    h.open('d', `${h.envLine()} node ${CLI} --help x`);
    await h.waitFor(/Usage: whatnext[\s\S]*\[exit 0\]/, 8000, 'd');
  });

  it('whatnext の中のシェルで whatnext を起動すると断る', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    await h.keys('w');
    await h.waitFor(/Workbench created/);
    h.inner('send-keys', '-t', '=sh-a0000000:', `node ${CLI}; echo "[exit $?]"`, 'Enter');
    const out = await h.until(
      'whatnext in sh-a0000000 to exit',
      () => h.innerQuiet('capture-pane', '-p', '-J', '-t', '=sh-a0000000:'),
      v => /\[exit \d+\]/.test(v),
    );
    expect(out).toMatch(
      /whatnext: this shell runs inside whatnext\. Run "whatnext" in another split or window of your terminal\./,
    );
    expect(out).toMatch(/\[exit 1\]/);
  });

  it('claude の Bash(CLAUDECODE=1)で起動すると、whatnext の中でなくても断る(#300)', async () => {
    h = new Harness();
    h.port = 15997;
    h.open('a', `${h.envLine()} CLAUDECODE=1 node ${CLI}`);
    await h.waitFor(/whatnext: this shell runs inside whatnext\.[\s\S]*\[exit 1\]/, 8000, 'a');
    h.open('b', `${h.envLine()} CLAUDECODE=1 node ${CLI} workbench`);
    await h.waitFor(/whatnext: this shell runs inside whatnext\.[\s\S]*\[exit 1\]/, 8000, 'b');
  });

  it('29: tmux がないと英語で示して終了する', async () => {
    h = new Harness();
    h.port = 15998;
    const bin = join(h.dir, 'notmux');
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, 'node'));
    h.open(
      'a',
      `env -u TMUX -u CLAUDECODE WHATNEXT_ROLE= WHATNEXT_TMUX_SOCKET=${h.socket} WHATNEXT_PORT=15998 PATH=${bin} node ${CLI}`,
    );
    await h.waitFor(/whatnext: tmux is not installed\.[\s\S]*\[exit 1\]/, 8000, 'a');
  });

  it('tmux が古いと、版と要る版を英語で示して終了する', async () => {
    h = new Harness();
    h.port = 15996;
    const bin = join(h.dir, 'oldtmux');
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, 'node'));
    writeFileSync(join(bin, 'tmux'), '#!/bin/sh\necho "tmux 3.4"\n', {mode: 0o755});
    h.open(
      'a',
      `env -u TMUX -u CLAUDECODE WHATNEXT_ROLE= WHATNEXT_TMUX_SOCKET=${h.socket} WHATNEXT_PORT=15996 PATH=${bin}:/bin:/usr/bin node ${CLI}`,
    );
    await h.waitFor(
      /whatnext: tmux 3\.4 is too old\. whatnext needs tmux 3\.5 or newer\. Update tmux and try again\.[\s\S]*\[exit 1\]/,
      8000,
      'a',
    );
  });

  it('50: 版の違う whatnext を起動すると、動いている一覧につながり、そのことが出る', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    // 版だけを変えたものを、リポジトリの中の一時の場所に置く(パッケージはリポジトリの node_modules から引く)
    const other = join(REPO, 'test', 'e2e', '.tmp', h.socket);
    mkdirSync(other, {recursive: true});
    cpSync(join(REPO, 'dist'), join(other, 'dist'), {recursive: true});
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
    writeFileSync(join(other, 'package.json'), JSON.stringify({...pkg, version: '9.9.9'}));
    h.open('second', `${h.envLine()} node ${join(other, 'dist', 'src', 'cli.js')}`);
    await h.waitFor(
      new RegExp(`whatnext ${pkg.version.replace(/\./g, '\\.')} is still running\\. Quit it to start 9\\.9\\.9\\.`),
      10000,
      'second',
    );
    await h.keysTo('second', 'q');
    await h.waitFor(/\[exit 0\]/, 8000, 'second');
    h.open('third', `${h.envLine()} node ${join(other, 'dist', 'src', 'cli.js')}`);
    await h.waitFor(/SESSION/, 10000, 'third');
    expect(h.inner('show', '-gv', '@wn_version').trim()).toBe('9.9.9');
    expect(h.screen('third')).not.toMatch(/is still running/);
  });
});

describe('更新と Usage', () => {
  it('2・13・38: 更新中は refreshing...、更新キーで Refreshed.。Usage は戻ったときに取り直すが 60 秒以内なら取り直さない。60 秒で自動で更新する', async () => {
    // 60 秒の間隔を、環境変数で短くする(#348)。起動のあとに Usage を取ってから attach から戻る(取り直さない)
    // までは、手元で約2秒だが、CPU に負荷がかかると大きく延びる(コアあたり3つの busy loop を優先して回すと
    // 13.5 秒を見た)。10 秒では負荷で取り直しが先に来て落ちたので、どちらの間隔もそれより十分に長くし、更新の
    // 間隔は取り直しの最短の間隔以上にする(大小は既定と同じ。最後に戻ったときに取り直すのは、そのため)
    const USAGE_MIN_MS = 20_000;
    const REFRESH_MS = 20_000;
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'}), bg('b', {name: 'beta', state: 'working', status: 'busy'})]);
    await h.start({
      env: {WHATNEXT_REFRESH_MS: String(REFRESH_MS), WHATNEXT_USAGE_MIN_MS: String(USAGE_MIN_MS)},
    });
    await h.waitFor(/session 42% \(resets 2:09pm\) · week \(all models\) 25% \(resets Sep 29 9:59am\)/);
    // tmux 3.5a/3.6a では、起動の直後に下の2行が1行上に描かれ、少しして下にそろう(#337)。そろうまで待つ
    await h.waitFor(s => {
      const ls = s.replace(/\n$/, '').split('\n');
      return /^session 42%/.test(ls.at(-2) ?? '') && (ls.at(-1) ?? '').trim() !== '';
    });
    expect(h.lines().at(-2)).toMatch(/^session 42%/);
    expect(h.file('usage.count')).toBe('1');
    // 更新キー
    h.conf({agentsDelay: 1500});
    await h.keys('r');
    await h.waitFor(/refreshing\.\.\./);
    await h.waitFor(/Refreshed\./);
    // 取り直しの最短の間隔(既定は 60 秒)以内に attach から戻っても取り直さない
    await h.keys('Enter');
    await h.waitFor(/fake claude attached/);
    await h.keys('C-q', 'C-l');
    await h.waitFor(/^> alpha/m);
    // 戻ったときの処理(debug.log に return が出る)は、Usage を取り直すかを決めてから、更新を始める。その更新が終わるまで
    // 待ってから数える。取り直すなら、claude -p は、その更新の claude agents(1.5 秒かかる)より先に始まっている。
    // 終わったことは、戻ったときの処理よりあとに処理されるキー(入力欄を開いて閉じる)の描き直しに refreshing... が
    // 出ていないことで見る(更新キーで待つと、起動時の取得から負荷で最短の間隔を越えたとき、そのキーが取り直してしまう)。
    // 固定の時間で待つと、負荷で取り直しが始まる前に数えて通ってしまう(#383)
    await h.until(
      'return a0000000 in debug.log',
      () => h.log(),
      v => / return a0000000$/m.test(v),
    );
    await h.keys('e');
    await h.waitFor(/Note for alpha/);
    await h.keys('Escape');
    await h.waitFor(s => !/Note for/.test(s) && /q quit/.test(s) && !/refreshing\.\.\./.test(s), 15000);
    expect(h.calls().filter(c => c.args[0] === '-p')).toHaveLength(1);
    expect(h.file('usage.count')).toBe('1');
    // 更新の間隔(既定は 60 秒)たつと自動で更新し、戻ると取り直す
    h.conf({});
    h.update('beta', {state: 'done', status: 'idle'});
    // 更新と更新の間は並びも段も変わらない。一定の時間に更新が起きないこと自体を確かめるので、あとに待てる出来事がなく、
    // 固定の時間で待つ(#383)
    await sleep(3000);
    expect(h.screen()).toMatch(/beta +Working/);
    await h.waitFor(/beta +Review/, REFRESH_MS + 8000);
    await h.keys('Enter');
    await h.waitFor(/fake claude attached/);
    await h.keys('C-q', 'C-l');
    await h.waitFor(() => h.file('usage.count') === '2', 5000);
  }, 60000);

  it('13: Usage を一度も取れていないときは出さず、一覧はふだんどおり', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    h.conf({usageFail: true});
    // 取り直しの最短の間隔を短くし、更新キーで2回目の取得を始められるようにする
    await h.start({env: {WHATNEXT_USAGE_MIN_MS: '1'}});
    // 取得している間は取り直さないので、2回目の claude -p が呼ばれたら、1回目(失敗)の結果は扱い終えている。
    // そのあとに押したキーの描き直し(入力欄を開いて閉じる)が出るまで待ってから確かめる。固定の時間で待つと、
    // 負荷で1回目の結果を扱う前に確かめて通ってしまう(#383)
    const usageCalls = () => h.calls().filter(c => c.args[0] === '-p').length;
    // 1回目の取得中に押した更新キーは取り直さないので、2回目が呼ばれるまで押し直す
    for (let i = 0; ; i++) {
      await h.keys('r');
      try {
        await h.until(
          'the second claude -p',
          () => String(usageCalls()),
          v => Number(v) >= 2,
          1000,
        );
        break;
      } catch (e) {
        if (i === 9) throw e;
      }
    }
    await h.keys('e');
    await h.waitFor(/Note for alpha/);
    await h.keys('Escape');
    await h.waitFor(s => !/Note for/.test(s) && /q quit/.test(s));
    expect(h.screen()).not.toMatch(/session \d+%/);
    expect(h.screen()).toMatch(/alpha/);
  });
});
