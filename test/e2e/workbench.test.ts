import {execFileSync} from 'node:child_process';
import {afterEach, describe, expect, it} from 'vitest';
import {bg, CLI, Harness, sid, sleep, tty} from './harness.js';

// 作業台と作業台の画面、終了と端末のウィンドウを閉じたとき(PRODUCT.md「作業台」「終了と、端末のウィンドウを閉じたとき」)。

let h: Harness;
afterEach(() => h?.cleanup());

const wbClient = () => h.clients().find(c => c.session.startsWith('sh-') || c.session === 'wbguide');

describe('作業台の画面', () => {
  it('25・57: 作業台がないことと場所が出て、Enter で作る。カーソルに追従し、カーソルを動かしただけでは作らない。attach にも追従する', async () => {
    h = new Harness();
    const app = h.repo('app');
    const lib = h.repo('lib');
    h.agents([
      bg('a', {cwd: app, name: 'alpha'}),
      bg('b', {cwd: lib, name: 'beta'}),
      tty('q', {cwd: lib, name: 'poke'}),
    ]);
    await h.start();
    await h.startWorkbench();
    // 案内の文とステータス行の名前は、一覧が別々に入れ、別々に描かれる(負荷が高いと順がずれる)ので、両方を待つ。
    // 案内のセッションには分割とウィンドウのキーを出さず、セッション名だけを出す
    await h.waitFor(
      s =>
        /No workbench for alpha yet\.\nEnter: open a shell in .*app/.test(s) &&
        /workbench: alpha$/.test(s.replace(/\n$/, '').split('\n').at(-1)?.trimEnd() ?? ''),
      5000,
      'wb',
    );
    await h.select('beta');
    await h.waitFor(/No workbench for beta yet/, 5000, 'wb');
    await h.select('poke');
    await h.waitFor(/poke is an interactive session\. It has no workbench\./, 5000, 'wb');
    expect(h.sessions().filter(s => s.startsWith('sh-'))).toEqual([]);
    await h.select('alpha');
    await h.waitFor(/No workbench for alpha yet/, 5000, 'wb');
    await h.keysTo('wb', 'Enter');
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    await h.type('echo wb-$((20+22))', 'wb');
    await h.keysTo('wb', 'Enter');
    await h.waitFor(/wb-42/, 5000, 'wb');
    // attach すると、作業台の画面もそのセッションの作業台に切り替わる
    await h.select('beta');
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to b0000000/);
    await h.waitFor(/No workbench for beta yet/, 5000, 'wb');
    // claude の画面に打った文字は作業台に入らない
    await h.type('hello');
    expect(h.screen('wb')).not.toMatch(/hello/);
    expect(h.file('attach-input.log')).toMatch(/hello/);
    await h.keys('C-q', 'C-l');
    await h.waitFor(/^> beta/m);
  });

  it('26・59: 作業台の分割と動いているものは、セッションを移っても残る。2つ目の作業台の画面を開くと前のほうはシェルに戻る', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'}), bg('b', {name: 'beta'})]);
    await h.start();
    await h.startWorkbench();
    await h.waitFor(/No workbench for alpha/, 5000, 'wb');
    await h.keysTo('wb', 'Enter');
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    await h.keysTo('wb', 'C-q', '%');
    const commands = () =>
      h.innerQuiet('list-panes', '-t', '=sh-a0000000:', '-F', '#{pane_current_command}').trim().split('\n');
    await h.until(
      '2 panes in sh-a0000000',
      () => h.innerQuiet('list-panes', '-t', '=sh-a0000000:', '-F', '#{pane_id}').trim(),
      v => v.split('\n').length === 2,
    );
    await h.type('sleep 1001', 'wb');
    await h.keysTo('wb', 'Enter');
    await h.keysTo('wb', 'C-q', 'Left');
    await h.type('sleep 1002', 'wb');
    await h.keysTo('wb', 'Enter');
    await h.until(
      'sleep in both panes of sh-a0000000',
      () => commands().join(' '),
      v => v === 'sleep sleep',
    );
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to a0000000/);
    await h.keys('C-q', 'C-l');
    await h.select('beta');
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to b0000000/);
    await h.waitFor(/No workbench for beta/, 5000, 'wb');
    await h.keys('C-q', 'C-l');
    await h.select('alpha');
    await h.keys('Enter');
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    expect(
      h.inner('list-panes', '-t', '=sh-a0000000:', '-F', '#{pane_current_command}').trim().split('\n').sort(),
    ).toEqual(['sleep', 'sleep']);
    // 2つ目の作業台の画面
    await h.startWorkbench('wb2');
    await h.waitFor(/\[exit 0\]/, 5000, 'wb');
    await h.waitFor(() => h.clients().some(c => c.session === 'sh-a0000000'), 5000);
    expect(h.clients().length).toBe(2);
    // whatnext の画面だけを閉じても、作業台の画面は最後の作業台を映したまま
    await h.closeMain();
    // 一覧はクライアントの出入りと頼みごとを、知らせを受けた順に扱う。whatnext の画面が離れたあとに作業台の画面で
    // 一覧に戻るキーを押し、一覧がそれに答える(画面が閉じていると知らせる)まで待ってから確かめる。固定の時間で
    // 待つと、負荷で一覧が離れたことを扱う前に確かめて通ってしまう(#383)
    await h.keysTo('wb2', 'C-q', 'C-l');
    await h.waitFor(/The list is not open\./, 5000, 'wb2');
    expect(h.clients().map(c => c.session)).toEqual(['sh-a0000000']);
    await h.start();
    await h.select('beta');
    await h.waitFor(/No workbench for beta/, 5000, 'wb2');
  });

  it('59: whatnext が動いていないときに whatnext workbench を実行すると断る', async () => {
    h = new Harness();
    h.port = 14999;
    h.open('wb', `${h.envLine()} node ${CLI} workbench`);
    await h.waitFor(/whatnext is not running\. Start whatnext first\.\n\[exit 1\]/, 8000, 'wb');
  });

  it('28・49: claude のキーは claude に届く。作業台の Ctrl+Z はジョブ停止。最後のシェルを exit すると Workbench closed. と案内が出る', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    await h.startWorkbench();
    await h.keys('Enter');
    await h.waitFor(/fake claude attached/);
    await h.keys('C-b', 'C-g');
    await h.until(
      'C-b and C-g in attach-input.log',
      () => h.file('attach-input.log'),
      v => /\\u0002/.test(v) && /\\u0007/.test(v),
    );
    // 作業台がないとき、claude の画面のステータス行の左は空
    await h.keysTo('wb', 'Enter');
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    await h.waitFor(/workbench: alpha {2}0:\S+\* {2}· \^Q% split │ · \^Q" split ─ · \^Qc window/, 5000, 'wb');
    await h.type('sleep 1003', 'wb');
    await h.keysTo('wb', 'Enter');
    await h.waitFor(/⚙ sleep 1003/, 10000);
    await h.keysTo('wb', 'C-z');
    await h.waitFor(/suspended|Stopped|停止/i, 5000, 'wb');
    // 止めたジョブの pid を kill の前に控える。死んだあとシェルが回収するまではゾンビとして残り、
    // その args は `<defunct>` などに変わるので、args では片付いたかを見分けられない
    const pane = h.inner('display', '-p', '-t', '=sh-a0000000:', '#{pane_pid}').trim();
    const stopped = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], {encoding: 'utf8'})
      .split('\n')
      .map(l => l.trim().split(/\s+/))
      .filter(r => r[1] === pane && /sleep 1003/.test(r.slice(2).join(' ')))
      .map(r => r[0]);
    expect(stopped).toHaveLength(1);
    await h.type('kill %1', 'wb');
    await h.keysTo('wb', 'Enter');
    // 止めたジョブが片付く(シェルが子を回収する)まで待つ。残っているうちに exit すると、シェルが終了を断る。
    // ゾンビも ps に出るので、控えた pid が ps から消えたら回収が済んでいる
    await h.until(
      `the stopped sleep 1003 (pid ${stopped[0]}) to be reaped by the shell of sh-a0000000`,
      () =>
        execFileSync('ps', ['-A', '-o', 'pid=,stat=,args='], {encoding: 'utf8'})
          .split('\n')
          .filter(l => l.trim().split(/\s+/)[0] === stopped[0])
          .join('\n'),
      v => v === '',
    );
    await h.type('exit', 'wb');
    await h.keysTo('wb', 'Enter');
    await h.waitFor(/Workbench closed\.\nNo workbench for alpha yet\./, 8000, 'wb');
    expect(h.sessions()).not.toContain('sh-a0000000');
    // 閉じたあとに作り直さないこと。一覧は知らせと頼みごとを順に扱うので、閉じた知らせのあとに claude の画面で
    // ctrl+q ctrl+v を頼み、VS Code を開くまで待ってから確かめる。固定の時間で待つと、負荷で作り直しが始まる前に
    // 確かめて通ってしまう(#383)
    await h.keys('C-q', 'C-v');
    await h.until(
      'a line in open.log',
      () => h.file('open.log').trim(),
      v => v.split('\n').length === 1 && v !== '',
    );
    expect(h.sessions()).not.toContain('sh-a0000000');
    await h.keysTo('wb', 'Enter');
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    await h.waitFor(/⌂ workbench \(shell\)/, 10000);
    // 案内した ^Qc と ^Q" が効き、ウィンドウが2つでもキーはウィンドウの一覧のあとに続く
    await h.keysTo('wb', 'C-q', 'c');
    await h.waitFor(/workbench: alpha {2}0:\S+ 1:\S+\* {2}· \^Q% split │/, 5000, 'wb');
    await h.keysTo('wb', 'C-q', '"');
    // 上下に分かれるので、2つのペインの上端が違う
    const tops = () =>
      new Set(h.inner('list-panes', '-t', '=sh-a0000000:1', '-F', '#{pane_top}').trim().split('\n')).size;
    await h.waitFor(() => tops() === 2, 5000);
  });

  it('30: 作業台で動いているものが一覧に ⚙ で出て、終わると次の更新で消える', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    await h.keys('w');
    await h.waitFor(/Workbench created\. Run "whatnext workbench" in a split to see it\./);
    // 決まった時間で終わるコマンド(sleep 2 など)だと、exec の遅れで待ちが長引いたとき、確かめる前に終わってしまう。
    // 終わらないものを動かし、確かめたあとでテストが終わらせる
    h.inner('send-keys', '-t', '=sh-a0000000:', 'sleep 1008 | cat', 'Enter');
    const pane = h.inner('display', '-p', '-t', '=sh-a0000000:', '#{pane_pid}').trim();
    const ps = () =>
      execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,tpgid=,args='], {encoding: 'utf8'})
        .split('\n')
        .map(l => l.trim().split(/\s+/))
        .filter(r => r.length >= 5);
    // シェルの前面のプロセスグループにいる子の pid と args
    const foreground = () => {
      const rows = ps();
      const tpgid = rows.find(r => r[0] === pane)?.[3];
      return rows.filter(r => r[1] === pane && r[2] === tpgid).map(r => ({pid: r[0], args: r.slice(4).join(' ')}));
    };
    // パイプの2つとも exec し終えるまで待つ。前面のコマンド(#{pane_current_command})は1つ目が exec した時点で変わるので足りない
    await h.until(
      'sleep 1008 and cat in the foreground of sh-a0000000',
      () =>
        foreground()
          .map(p => p.args)
          .sort()
          .join(' | '),
      v => v === 'cat | sleep 1008',
    );
    await h.refresh();
    expect(h.screen()).toMatch(/^ {4}⚙ sleep 1008 \| cat$/m);
    // sleep を終わらせると cat も入力の終わりで終わる。シェルが2つとも回収して端末の前面に戻るまで待つ
    const sleeper = foreground().find(p => p.args === 'sleep 1008');
    expect(sleeper).toBeDefined();
    process.kill(Number(sleeper?.pid), 'SIGTERM');
    await h.until(
      'the shell of sh-a0000000 to be back in the foreground',
      () => {
        const shell = ps().find(r => r[0] === pane);
        return shell ? `pgid=${shell[2]} tpgid=${shell[3]}` : '';
      },
      v => /^pgid=(\d+) tpgid=\1$/.test(v),
    );
    await h.refresh();
    expect(h.screen()).not.toMatch(/⚙/);
  });

  it('Ghostty でない端末では、一覧の t と ctrl+q ctrl+t は w と同じに働く(作って知らせる、2回目は already exists)', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'}), bg('b', {name: 'beta'})]);
    await h.start();
    await h.select('alpha');
    await h.keys('t');
    await h.waitFor(/Workbench created\. Run "whatnext workbench" in a split to see it\./);
    expect(h.sessions()).toContain('sh-a0000000');
    await h.keys('t');
    await h.waitFor(/Workbench already exists for alpha\./);
    await h.select('beta');
    await h.keys('Enter');
    await h.waitFor(/fake claude attached/);
    await h.keys('C-q', 'C-t');
    await h.waitFor(/Workbench created\. Run "whatnext workbench" in a split to see it\./);
    expect(h.sessions()).toContain('sh-b0000000');
  });

  it('58・60: ctrl+q ctrl+w で作り、2回目は already exists。作業台の画面の ctrl+q ctrl+l、ctrl+q ctrl+v、ctrl+q c', async () => {
    h = new Harness();
    const app = h.repo('app');
    h.agents([bg('a', {cwd: app, name: 'alpha'})]);
    await h.start();
    await h.keys('Enter');
    await h.waitFor(/fake claude attached/);
    // worktree に入ったあとに押すと、その場所で作る
    const wt = `${app}/.claude/worktrees/x`;
    execFileSync('git', ['-C', app, 'worktree', 'add', '-q', '-b', 'x', wt]);
    h.update('alpha', {cwd: wt});
    await h.keys('C-q', 'C-w');
    await h.waitFor(/Workbench created\. Run "whatnext workbench" in a split to see it\./);
    expect(h.inner('display', '-p', '-t', '=sh-a0000000:', '#{pane_current_path}').trim()).toBe(wt);
    await h.keys('C-q', 'C-w');
    await h.waitFor(/Workbench already exists for alpha\./);
    await h.startWorkbench();
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    await h.keysTo('wb', 'C-q', 'C-v');
    await h.waitFor(/Opened .*worktrees\/x in VS Code\./, 5000, 'wb');
    expect(h.file('open.log')).toContain(`vscode://file${wt}/?windowId=_blank`);
    await h.keysTo('wb', 'C-q', 'c');
    const windows = () => h.innerQuiet('list-windows', '-t', '=sh-a0000000', '-F', '#{window_index}').trim();
    await h.until('2 windows in sh-a0000000', windows, v => v.split('\n').length === 2);
    await h.keysTo('wb', 'C-q', 'C-l');
    await h.waitFor(/^> alpha/m);
    // 2つ目のあとに余計に作っていないこと(#351)。tmux は作業台の画面のキーを順に扱うので、あとに押した一覧に戻る
    // キーが効いたあとに数える。固定の時間で待つと、負荷で余計な1つができる前に数えて通ってしまう(#383)
    expect(windows().split('\n').length).toBe(2);
  });

  it('60: whatnext の画面を閉じているときに作業台の画面で一覧に戻るキーを押すと、何もせず知らせる', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    await h.keys('w');
    await h.startWorkbench();
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    await h.closeMain();
    await h.keysTo('wb', 'C-q', 'C-l');
    await h.waitFor(/The list is not open\. Run "whatnext" to open it\./, 5000, 'wb');
  });

  it('29: 作業台を持つセッションを消すと作業台も閉じ、動いていれば確認する。作業台の画面は次のものに切り替わる', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha', state: 'stopped', pid: undefined, status: undefined}), bg('b', {name: 'beta'})]);
    await h.start();
    await h.select('alpha');
    await h.keys('w');
    await h.startWorkbench();
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    h.inner('send-keys', '-t', '=sh-a0000000:', 'sleep 1004', 'Enter');
    await h.waitForCommand('=sh-a0000000:', 'sleep');
    await h.keys('C-x');
    await h.waitFor(/Press Ctrl\+X again within 2s to delete\./);
    await h.keys('C-x');
    await h.waitFor(/Delete alpha and stop sleep 1004\? \[y\/N\]/);
    await h.keys('n');
    await h.waitFor(/alpha +Stopped/);
    expect(h.sessions()).toContain('sh-a0000000');
    await h.keys('C-x');
    await sleep(300);
    await h.keys('C-x');
    await h.waitFor(/Delete alpha and stop/);
    await h.keys('y');
    await h.waitDeleted('alpha');
    expect(h.sessions()).not.toContain('sh-a0000000');
    await h.waitFor(/No workbench for beta/, 5000, 'wb');
  });

  it('案内のセッションが消えていても、whatnext workbench は作り直して開き、名前も出る', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    h.inner('kill-session', '-t', '=wbguide');
    await h.startWorkbench();
    await h.waitFor(/No workbench for alpha yet/, 5000, 'wb');
    await h.waitFor(/workbench: alpha/, 5000, 'wb');
    expect(wbClient()?.session).toBe('wbguide');
  });

  it('作業台を映している間に案内のセッションが消えても、一覧が作り直し、最後のシェルを抜けると案内に戻る', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    await h.startWorkbench();
    await h.waitFor(/No workbench for alpha yet/, 5000, 'wb');
    await h.keysTo('wb', 'Enter');
    await h.waitFor(() => wbClient()?.session === 'sh-a0000000', 5000);
    const before = h.inner('display', '-p', '-t', '=wbguide:', '#{pane_pid}').trim();
    h.inner('kill-session', '-t', '=wbguide');
    await h.waitFor(() => {
      const now = h.innerQuiet('display', '-p', '-t', '=wbguide:', '#{pane_pid}').trim();
      return now !== '' && now !== before;
    }, 5000);
    await h.type('exit', 'wb');
    await h.keysTo('wb', 'Enter');
    await h.waitFor(/Workbench closed\.\nNo workbench for alpha yet/, 5000, 'wb');
    expect(wbClient()?.session).toBe('wbguide');
  });

  it('案内のプログラムが終わっても、案内のセッションは残り、起動し直す', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    await h.startWorkbench();
    await h.waitFor(/No workbench for alpha yet/, 5000, 'wb');
    const pid = () => Number(h.innerQuiet('display', '-p', '-t', '=wbguide:', '#{pane_pid}').trim());
    const before = pid();
    process.kill(before, 'SIGKILL');
    await h.waitFor(() => pid() > 0 && pid() !== before, 8000);
    expect(h.sessions()).toContain('wbguide');
    expect(wbClient()?.session).toBe('wbguide');
    await h.waitFor(/No workbench for alpha yet/, 5000, 'wb');
    // tmux はシグナルを、macOS では名前(kill)、Linux では番号(9)で出す(sys_signame があるかによる)
    expect(h.inner('show', '-gv', '@wn_guide_died')).toMatch(/signal=(kill|9) /);
  });

  it('案内のセッションで分割して案内のペインだけを閉じても、カーソルを動かすと案内が戻り、分割で動かしていたものは止めない', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'}), bg('b', {name: 'beta'})]);
    await h.start();
    await h.startWorkbench();
    await h.waitFor(/No workbench for alpha yet/, 5000, 'wb');
    const guide = h.inner('display', '-p', '-t', '=wbguide:', '#{pane_id}').trim();
    await h.keysTo('wb', 'C-q', '%');
    const guidePanes = () => h.innerQuiet('list-panes', '-t', '=wbguide:', '-F', '#{pane_id}').trim();
    await h.until('2 panes in wbguide', guidePanes, v => v.split('\n').length === 2);
    await h.type('sleep 1004', 'wb');
    await h.keysTo('wb', 'Enter');
    await h.waitForCommand('=wbguide:', 'sleep');
    // 2つ目のあとに余計に分けていないこと(#351)。tmux は作業台の画面のキーを順に扱うので、あとに打った sleep が
    // 新しいペインで動いてから数える。固定の時間で待つと、負荷で余計な1つができる前に数えて通ってしまう(#383)
    expect(guidePanes().split('\n').length).toBe(2);
    const mine = h.inner('display', '-p', '-t', '=wbguide:', '#{pane_id}').trim();
    h.inner('kill-pane', '-t', guide);
    await h.select('beta');
    await h.waitFor(/No workbench for beta yet/, 5000, 'wb');
    const panes = h.inner('list-panes', '-s', '-t', '=wbguide', '-F', '#{pane_id} #{pane_dead} #{@wn_guide_pane}');
    expect(panes).toMatch(/^%\d+ 0 1$/m);
    expect(panes).toContain(`${mine} 0 `);
    expect(h.inner('display', '-p', '-t', mine, '#{pane_current_command}').trim()).toBe('sleep');
  });

  it('案内のプログラムが続けて落ちると、6回目で起動し直すのをやめ、死んだペインのまま作業台の画面に残る', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    await h.startWorkbench();
    await h.waitFor(/No workbench for alpha yet/, 5000, 'wb');
    const pane = (f: string) => h.innerQuiet('display', '-p', '-t', '=wbguide:0.0', f).trim();
    const died = () => h.innerQuiet('show', '-gv', '@wn_guide_died').trim();
    let lastDied = '';
    for (let i = 0; i < 6; i++) {
      const pid = Number(pane('#{pane_pid}'));
      lastDied = died();
      process.kill(pid, 'SIGKILL');
      if (i < 5) await h.waitFor(() => pane('#{pane_dead}') === '0' && Number(pane('#{pane_pid}')) !== pid, 8000);
    }
    await h.waitFor(() => pane('#{pane_dead}') === '1', 5000);
    // 起動し直すかは pane-died のフックの sh(@wn_paned_sh)が決め、起動し直すときは同じ sh の中で起動し直す。
    // 6回目の死を書き留めた(@wn_guide_died が変わった)あと、その sh が終わるまで待つ。終わった sh は最後に一覧へ
    // 知らせるので、そのあとに作業台の画面で ctrl+q ctrl+v を頼み、一覧が VS Code を開くまで待つ(一覧は知らせと
    // 頼みごとを順に扱う)。固定の時間で待つと、負荷で起動し直す前に確かめて通ってしまう(#383)
    await h.until('the 6th death in @wn_guide_died', died, v => v !== '' && v !== lastDied);
    await h.until(
      'the pane-died hook (@wn_paned_sh) to finish',
      () =>
        execFileSync('ps', ['-A', '-ww', '-o', 'args='], {encoding: 'utf8'})
          .split('\n')
          // フックが動かす sh と、その中で本文を動かす sh(本文に tmux -L '<ソケット>' を含み、引数で終わる)
          .filter(l => l.includes(h.socket) && (l.includes('@wn_paned_sh') || / wn wbguide %\d+$/.test(l)))
          .join('\n'),
      v => v === '',
    );
    await h.keysTo('wb', 'C-q', 'C-v');
    await h.until(
      'a line in open.log',
      () => h.file('open.log').trim(),
      v => v !== '',
    );
    expect(pane('#{pane_dead}')).toBe('1');
    expect(h.sessions()).toContain('wbguide');
    expect(wbClient()?.session).toBe('wbguide');
    // whatnext を起動し直すと、案内は出直し、数え直す
    process.kill(Number(h.inner('show', '-gv', '@wn_pid').trim()), 'SIGKILL');
    await h.waitFor(/\[exit 0\]/);
    await h.start();
    await h.waitFor(() => pane('#{pane_dead}') === '0', 5000);
    expect(pane('#{@wn_respawned}')).toBe('');
    await h.waitFor(/No workbench for alpha yet/, 5000, 'wb');
  });

  it('whatnext workbench がつなげなかったときは、tmux のエラーと理由を消さずに残し、1 で終わる', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    // 端末がないと tmux の attach は `open terminal failed` で失敗する
    let out = '';
    let code = 0;
    try {
      execFileSync('sh', ['-c', `${h.envLine()} node '${CLI}' workbench </dev/null 2>&1`], {encoding: 'utf8'});
    } catch (e) {
      const err = e as {stdout: string; status: number};
      out = err.stdout;
      code = err.status;
    }
    expect(code).toBe(1);
    expect(out).toMatch(/open terminal failed/);
    expect(out).toContain('whatnext: could not open the workbench screen (tmux session "wbguide").');
    expect(out).not.toContain('\x1b[1A');
  });

  it('Ghostty の分割から起動して失敗したときは、キーを待ってから終わる', async () => {
    h = new Harness();
    h.open('wb', `${h.envLine({WHATNEXT_WORKBENCH_SPLIT: '1'})} node '${CLI}' workbench`, {cols: 80, rows: 10});
    await h.waitFor(/whatnext is not running\. Start whatnext first\.\nPress any key to close\./, 5000, 'wb');
    expect(h.screen('wb')).not.toMatch(/\[exit/);
    await h.keysTo('wb', 'x');
    await h.waitFor(/\[exit 1\]/, 5000, 'wb');
  });
});

describe('終了と、端末のウィンドウを閉じたとき', () => {
  it('31・11: 作業台で動いていれば確認し、y ですべて閉じて終了する。セッションは動き続ける', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha', state: 'working', status: 'busy'})]);
    await h.start();
    await h.keys('w');
    await h.waitForSession('sh-a0000000');
    h.inner('send-keys', '-t', '=sh-a0000000:', 'sleep 1005', 'Enter');
    await h.waitForCommand('=sh-a0000000:', 'sleep');
    await h.keys('q');
    await h.waitFor(/Quit and stop 1 running command\? alpha: sleep 1005 \[y\/N\]/);
    await h.keys('Enter');
    await h.waitFor(s => !/Quit and stop/.test(s));
    expect(h.sessions()).toContain('sh-a0000000');
    await h.keys('q');
    await h.waitFor(/Quit and stop/);
    await h.keys('y');
    await h.waitFor(/\[exit 0\]/);
    expect(h.sessions()).toEqual([]);
    expect(h.calls().some(c => c.args[0] === 'stop')).toBe(false);
  });

  it('31: 何も動いていなければ確認せずに終了する', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    await h.keys('w');
    await h.keys('q');
    await h.waitFor(/\[exit 0\]/);
  });

  it('32: 端末のウィンドウを閉じても終了せず、起動し直すと同じ一覧に戻り、見ていたセッションが先頭に上がる', async () => {
    h = new Harness();
    const app = h.repo('app');
    h.agents([bg('a', {cwd: app, name: 'alpha'}), bg('b', {cwd: app, name: 'beta', state: 'working', status: 'busy'})]);
    await h.start();
    await h.select('alpha');
    await h.keys('e');
    await h.type('メモ');
    await h.keys('Enter');
    await h.keys('f');
    await h.type('beta');
    await h.keys('Enter');
    await h.waitFor(/alpha +Waiting/);
    await h.select('beta');
    await h.keys('w');
    await h.waitForSession('sh-b0000000');
    h.inner('send-keys', '-t', '=sh-b0000000:', 'sleep 1006', 'Enter');
    await h.waitForCommand('=sh-b0000000:', 'sleep');
    await h.keys('Enter');
    await h.waitFor(/fake claude attached to b0000000/);
    const pid = h.inner('show', '-gv', '@wn_pid').trim();
    await h.closeMain();
    await h.start();
    const s = await h.waitFor(/^> └ beta/m);
    // 閉じても一覧は終わらない。開き直した画面を、閉じる前と同じ一覧のプロセスが扱う(見ていた beta から戻ったとして
    // debug.log に return を書く)まで待って確かめる。一覧は知らせを順に扱うので、閉じた知らせで終わるなら、ここには
    // 来ない。固定の時間で待つと、負荷で終わる前に確かめて通ってしまう(#383)
    await h.until(
      'return b0000000 in debug.log',
      () => h.log(),
      v => new RegExp(`\\[${pid}\\] return b0000000$`, 'm').test(v),
    );
    expect(h.inner('show', '-gv', '@wn_pid').trim()).toBe(pid);
    expect(h.sessions()).toContain('list');
    expect(s).toMatch(/alpha +Waiting/);
    expect(s).toMatch(/↳ メモ/);
    expect(h.inner('list-panes', '-t', '=sh-b0000000:', '-F', '#{pane_current_command}').trim()).toBe('sleep');
    expect(h.state().seen[sid('b')].attached).toBeGreaterThan(h.state().seen[sid('a')].first);
  });

  it('16: 別の端末のウィンドウで起動すると、一覧が新しいウィンドウに移り、前のウィンドウはシェルに戻る', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'})]);
    await h.start();
    h.open('second', `${h.envLine()} node ${CLI}`);
    await h.waitFor(/SESSION/, 8000, 'second');
    await h.waitFor(/\[exit 0\]/, 5000, 'main');
    expect(h.clients().length).toBe(1);
  });

  it('46: 一覧のプロセスが異常終了したあとに起動し直すと、作業台で動いているものを引き継ぐかを聞く', async () => {
    h = new Harness();
    h.agents([bg('a', {name: 'alpha'}), bg('b', {name: 'beta'})]);
    await h.start();
    await h.keys('w');
    await h.select('beta');
    await h.keys('w');
    await h.waitForSession('sh-a0000000');
    await h.waitForSession('sh-b0000000');
    // 一覧が作業台の用意を済ませる(status-format[0] などを書き、最後に同じ呼び出しで @wn_name を書く)まで待つ。
    // 済む前に書き換えると、あとから届いた用意に上書きされ、入れ直しが壊れていても最後の確かめが通ってしまう(#350)
    await h.until(
      '@wn_name on sh-a0000000',
      () => h.innerQuiet('show', '-qv', '-t', '=sh-a0000000:', '@wn_name').trim(),
      v => v !== '',
    );
    h.inner('send-keys', '-t', '=sh-a0000000:', 'sleep 1007', 'Enter');
    // 前の版で作った作業台のステータス行に見立てる
    h.inner('set', '-t', '=sh-a0000000:', 'status-format[0]', 'old');
    await h.waitForCommand('=sh-a0000000:', 'sleep');
    const pid = Number(h.inner('show', '-gv', '@wn_pid').trim());
    process.kill(pid, 'SIGKILL');
    await h.waitFor(/\[exit 0\]/);
    await h.start({wait: false});
    await h.waitFor(/1 command is still running from a previous whatnext: a0000000: sleep 1007\. Keep them\? \[Y\/n\]/);
    await sleep(300);
    expect(h.sessions()).not.toContain('sh-b0000000');
    await h.keys('Enter');
    await h.waitFor(/SESSION/);
    expect(h.inner('list-panes', '-t', '=sh-a0000000:', '-F', '#{pane_current_command}').trim()).toBe('sleep');
    expect(h.inner('show', '-v', '-t', '=sh-a0000000:', 'status-format[0]')).toMatch(/\^Q%% split/);
    // n なら止める
    process.kill(Number(h.inner('show', '-gv', '@wn_pid').trim()), 'SIGKILL');
    await h.waitFor(/\[exit 0\]/);
    await h.start({wait: false});
    await h.waitFor(/Keep them\? \[Y\/n\]/);
    await h.keys('n');
    await h.waitFor(/SESSION/);
    await sleep(300);
    expect(h.sessions()).not.toContain('sh-a0000000');
  });
});
