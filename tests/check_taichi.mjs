import { deepStrictEqual } from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  options: { 'manual-only': { type: 'boolean' } },
  allowPositionals: true,
});
const [url, originalUrl] = positionals;
if (!url || positionals.length > 2) {
  console.error('使い方: node tests/check_taichi.mjs URL [元の版のURL] [--manual-only]');
  process.exit(1);
}
const playwrightPath = process.env.PLAYWRIGHT_PATH;
const { chromium } = await import(playwrightPath ? pathToFileURL(playwrightPath).href : 'playwright');
let failures = 0;
const browser = await chromium.launch({ channel: 'chrome' });
// Each run uses a fresh browser profile.
const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
await context.addInitScript(() => {
  // Replace the browser's audio graph before either page can open a real audio context.
  const noop = () => {};
  const audioParam = () => ({
    value: 0,
    setValueAtTime: noop,
    linearRampToValueAtTime: noop,
    exponentialRampToValueAtTime: noop,
    cancelScheduledValues: noop,
  });
  const audioNode = () => ({ connect: noop, disconnect: noop });
  window.testPitches = [];
  class SilentAudioContext {
    currentTime = 0;
    sampleRate = 48000;
    state = 'running';
    destination = audioNode();

    createGain() { return { ...audioNode(), gain: audioParam() }; }
    createBiquadFilter() { return { ...audioNode(), frequency: audioParam(), Q: audioParam() }; }
    createDynamicsCompressor() {
      return {
        ...audioNode(), threshold: audioParam(), knee: audioParam(), ratio: audioParam(),
        attack: audioParam(), release: audioParam(),
      };
    }
    createOscillator() {
      return { ...audioNode(), frequency: audioParam(), stop: noop, start() {
        if (this.type === 'triangle') window.testPitches.push(Math.round(69+12*Math.log2(this.frequency.value/440)));
      } };
    }
    createBufferSource() { return { ...audioNode(), start: noop, stop: noop }; }
    createBuffer() { return { getChannelData: () => new Float32Array(0) }; }
  }
  Object.defineProperties(window, {
    AudioContext: { value: SilentAudioContext },
    webkitAudioContext: { value: SilentAudioContext },
    OfflineAudioContext: { value: undefined },
    webkitOfflineAudioContext: { value: undefined },
  });
});
const page = await context.newPage();
page.on('pageerror', e => { failures++; console.error('画面エラー', e.message); });
page.setDefaultTimeout(10000);
function assert(ok, message) { if (!ok) throw new Error(message); }
async function check(name, fn) {
  try { await fn(); console.log(`合格: ${name}`); }
  catch (e) { failures++; console.error(`不合格: ${name}: ${e.message}`); }
}

const cells = '#s3 .cell[data-col][data-row]';
const selector = (col, row) => `${cells}[data-col="${col}"][data-row="${row}"]`;
const progressions = [
  { name: '小室進行', chords: ['Am', 'F', 'G', 'C'] },
  { name: '6415進行', chords: ['Am', 'F', 'C', 'G'] },
  { name: '50年代進行', chords: ['C', 'Am', 'F', 'G'] },
  { name: '王道進行', chords: ['F', 'G', 'Em', 'Am'] },
  { name: 'カノン進行の まえはん', chords: ['C', 'G', 'Am', 'Em'] },
  { name: 'アクシス進行', chords: ['C', 'G', 'Am', 'F'] },
  { name: '循環コード', chords: ['C', 'Am', 'Dm', 'G'] },
  { name: 'ツーファイブワン', chords: ['Dm', 'G', 'C', 'C'] },
  { name: 'スリーコード', chords: ['C', 'F', 'G', 'C'] },
];
const startChordCard = chord => page.locator('#moods .mood').filter({
  has: page.locator('.nm').filter({ hasText: new RegExp(`^${chord}$`) }),
});
const nextChordCard = chord => page.locator('#mapGroups .optCard').filter({
  has: page.locator('.optName').filter({ hasText: new RegExp(`^${chord}$`) }),
});
async function visibleCells() {
  // Only rendered DOM is read; no application variables or functions are accessed.
  return page.locator(cells).evaluateAll(elements => elements.map(el => ({
    col: Number(el.dataset.col), row: Number(el.dataset.row),
    on: el.classList.contains('on'), rest: el.classList.contains('restcol'),
    tail: el.classList.contains('tail'),
  })));
}
async function cell(col, row) {
  if (!(await page.locator(selector(col, row)).isVisible())) {
    const tabs = page.locator('#halfTabs button');
    const count = await tabs.count();
    for (let i = 0; i < count; i++) {
      await tabs.nth(i).click();
      if (await page.locator(selector(col, row)).isVisible()) break;
    }
  }
  await page.locator(selector(col, row)).click();
}
async function notes() {
  const rendered = new Map();
  function collect(items) {
    // A tab click replaces the grid, so replace each column rather than appending it.
    for (const col of new Set(items.map(item => item.col))) rendered.set(col, []);
    for (const item of items) rendered.get(item.col).push(item);
  }
  collect(await visibleCells());
  if (rendered.size !== 16) {
    const tabs = page.locator('#halfTabs button');
    const selected = await page.locator('#halfTabs button.on').getAttribute('data-half');
    const count = await tabs.count();
    assert(count > 1, '16列が出ておらず、切替タブもない');
    for (let i = 0; i < count; i++) {
      await tabs.nth(i).click();
      collect(await visibleCells());
    }
    await page.locator(`#halfTabs button[data-half="${selected}"]`).click();
  }
  assert(rendered.size === 16, `盤面が${rendered.size}列しか読めない`);
  return Array.from({ length: 16 }, (_, col) => {
    const items = rendered.get(col);
    assert(items?.length === 8 && new Set(items.map(item => item.row)).size === 8,
      `${col}列の8段がそろっていない`);
    const heads = items.filter(item => item.on);
    const tails = items.filter(item => item.tail);
    const rests = items.filter(item => item.rest);
    assert(heads.length <= 1 && tails.length <= 1, `${col}列に複数の音がある`);
    assert(rests.length === 0 || rests.length === 8, `${col}列の休み表示が不完全`);
    assert(!(heads.length && tails.length) && !(rests.length && (heads.length || tails.length)),
      `${col}列の音・続き・休み表示が重複`);
    if (rests.length) return { rest: true };
    if (heads.length) return { row: heads[0].row };
    if (tails.length) return { tail: true, row: tails[0].row };
    return null;
  });
}
function maxSameRun(columns) {
  let last, run = 0, max = 0;
  for (const note of columns) {
    // Rests, gaps and tails neither count as a head nor break a run.
    if (!note || note.rest || note.tail) continue;
    run = note.row === last ? run + 1 : 1;
    last = note.row;
    max = Math.max(max, run);
  }
  return max;
}
async function setLength(length) {
  const button = page.locator(`.lenRow button[data-len="${length}"]`);
  await button.click();
  assert((await button.getAttribute('class')).split(/ +/).includes('on'), `長さ${length}を選べない`);
}
async function openStart(mode, target = url) {
  await page.goto(target);
  const modeButton = page.locator(mode === 'kantan' ? '#modeKantan' : '#modeJikkuri');
  await modeButton.click();
  assert((await modeButton.getAttribute('class')).split(/ +/).includes('on'), 'モードが選ばれていない');
  await page.locator('#startBtn').click();
}
async function chooseStartChord(chord) {
  await startChordCard(chord).click();
  await page.locator('#toBanso').click();
}
async function reset(mode, target = url) {
  await openStart(mode, target);
  const [first, ...next] = progressions[0].chords;
  if (target !== url && await startChordCard(first).count() === 0) {
    // The optional comparison URL also accepts the original mood-based edition.
    await page.locator('#diceMood').click();
    await page.locator('#toBanso').click();
  } else {
    await chooseStartChord(first);
    for (const chord of next) {
      await nextChordCard(chord).click();
      await page.locator('#progBarGo').click();
    }
  }
  await page.locator('#toMelody').click();
  await page.locator('#s3').waitFor({ state: 'visible' });
  if (mode === 'jikkuri') await setLength(1);
  assert((await notes()).every(note => note === null), '開始時の盤面が空ではない');
}
async function hint(fragment) {
  // Read immediately after the rejected click, before the temporary hint expires.
  const text = await page.locator('#toDone').textContent();
  assert(text.includes(fragment), `案内が違う: ${JSON.stringify(text)}`);
}

try {
  await check('14種類のコードのドレミ・和音・ベース・ひとつずつの音が一致', async () => {
    await openStart('kantan');
    const expected = {
      C:[0,4,7], Dm:[2,5,9], Em:[4,7,11], F:[5,9,0], G:[7,11,2], Am:[9,0,4], Bdim:[11,2,5],
      CM7:[0,4,7,11], Dm7:[2,5,9,0], Em7:[4,7,11,2], FM7:[5,9,0,4],
      G7:[7,11,2,5], Am7:[9,0,4,7], 'Bm7♭5':[11,2,5,9],
    };
    const kana = 'ド _ レ _ ミ ファ _ ソ _ ラ _ シ'.split(' ');
    const found = [];
    for (const set of ['basic','extra']) {
      await page.locator('#firstChoices [data-set="'+set+'"]').click();
      const cards = await page.locator('#moods .moodBox').evaluateAll(boxes => boxes.map(box => {
        const hear = button => {
          window.testPitches.length = 0;
          button.click();
          return window.testPitches.slice();
        };
        const [together, one] = box.querySelectorAll('.lisRow button');
        return {name: box.querySelector('.nm').textContent, kana:box.querySelector('.tp').textContent,
          chord:hear(together), separate:hear(one)};
      }));
      for (const card of cards) {
        found.push(card.name);
        const pcs=expected[card.name];
        deepStrictEqual(card.kana,pcs.map(n => kana[n]).join('・'),card.name+'の音名');
        deepStrictEqual(card.separate,pcs.map(pc=>60+pc+(pc<pcs[0]?12:0)),card.name+'の基本形');
        deepStrictEqual(card.chord.pop()%12,pcs[0],card.name+'のベース');
        deepStrictEqual(card.chord,card.separate,card.name+'の和音と分散音の高さ');
      }
    }
    deepStrictEqual(found,Object.keys(expected));
    assert(await page.locator('#toBanso').isDisabled(),'試聴だけで選択された');
  });
  for (const { name, chords } of progressions) {
    await check(`進行: ${name} の分岐・確定名・丸とへやの並び`, async () => {
      await openStart('kantan');
      await chooseStartChord(chords[0]);
      const go = page.locator('#progBarGo');
      const rooms = page.locator('#bars .bar');
      const melody = page.locator('#toMelody');
      for (const [index, chord] of chords.slice(1).entries()) {
        assert(await go.isDisabled(), `${chord}を選ぶ前に「きめる」を押せる`);
        const card = nextChordCard(chord);
        await card.waitFor({ state: 'visible' });
        const lead = card.locator('.optLead');
        const names = await lead.locator('b').allTextContents();
        assert(names.includes(name), `${chord}の分岐に${name}がない: ${names.join('、')}`);
        if (index === chords.length - 2) {
          assert((await lead.textContent()).trim() === name,
            `${chord}の最後の分岐に、回転した並びの別名が混ざっている`);
        }
        await card.click();
        assert(await nextChordCard(chord).and(page.locator('.on')).isVisible(), `${chord}が選ばれていない`);
        assert((await page.locator('#pathRow .pathNode.next').textContent()) === chord,
          `${chord}が次の丸に表示されない`);
        assert(await rooms.count() === 0 && await melody.isDisabled(), '4つを確定する前にへやかメロディが開く');
        await go.click();
      }
      assert((await page.locator('#progBarName').textContent()) === `✓ ${name}`, '確定欄の進行名が違う');
      assert((await page.locator('#mapHint b').textContent()) === name, '案内の進行名が違う');
      assert(await page.locator('#progMap').isHidden() && await melody.isEnabled(), '4つ確定後の画面が違う');
      deepStrictEqual(await page.locator('#pathRow .pathNode').allTextContents(), chords, '丸のコード順が違う');
      deepStrictEqual(await rooms.locator('.bname').allTextContents(), chords, 'へやのコード順が違う');
    });
  }
  await check('伴奏だけで保存し、再読込・差し替え・取り消し・メロディ追加に進める', async () => {
    const {chords}=progressions[0];
    await openStart('jikkuri');
    await chooseStartChord(chords[0]);
    for (const chord of chords.slice(1)) {
      await nextChordCard(chord).click();
      await page.locator('#progBarGo').click();
    }
    await page.locator('#adultBtn').click();
    assert((await page.locator('#mapHint .degreeLine').innerText()).includes('Ⅵm-Ⅳ-Ⅴ-Ⅰ'),'小室の度数');
    await page.locator('#finishBanso').click();
    await page.locator('#saveBtn').click();
    const saved=await page.evaluate(() => JSON.parse(localStorage.getItem('ongaku-kids-taichi-v1')).songs.at(-1));
    deepStrictEqual(saved.chords,chords);
    assert(saved.notes.length===16 && saved.notes.every(n=>n===null),'伴奏にメロディが付いた');
    await page.reload();
    await page.locator('#savedBox .open').first().click();
    await page.locator('#editBtn').click();
    await page.locator('#bars [data-bar="0"]').click();
    assert(await page.locator('.chordBtn').count()===14,'差し替えの種類');
    await page.locator('.chordBtn[data-cn="Bm7♭5"]').click();
    assert((await page.locator('#pathRow .pathNode').first().textContent())==='Bm7♭5','先頭の差し替え');
    await page.locator('#undoChord').click();
    deepStrictEqual(await page.locator('#bars .bname').allTextContents(),chords);
    await page.locator('#progBarGo').click();
    assert((await notes()).every(n=>n===null),'保存していない音がある');
  });
  for (const mode of ['kantan', 'jikkuri']) {
    await check(`a/g: ${mode} 同じ段は2個まで・拒否の案内・別の段は置ける`, async () => {
      await reset(mode);
      await cell(0, 0); await cell(1, 0); await cell(2, 0);
      await hint('おなじ 音は 2こ まで');
      let n = await notes();
      assert(n[0]?.row === 0 && n[1]?.row === 0 && n[2] === null, '3個目の制限が違う');
      await cell(2, 1); n = await notes();
      assert(n[2]?.row === 1, '別の段を置けない');
    });
    await check(`b: ${mode} 空の列をはさんでも続く`, async () => {
      await reset(mode);
      await cell(0, 0); await cell(2, 0); await cell(4, 0);
      const n = await notes();
      assert(n[0]?.row === 0 && n[2]?.row === 0 && n[1] === null && n[3] === null && n[4] === null,
        '空の列をはさんだ3個目の制限が違う');
    });
    await check(`c: ${mode} 休みをはさんでも続く`, async () => {
      await reset(mode);
      await cell(0, 0);
      await page.locator('#restBtn').click(); await cell(1, 0);
      await page.locator('#restBtn').click();
      await cell(2, 0); await cell(3, 0);
      const n = await notes();
      assert(n[0]?.row === 0 && n[1]?.rest && n[2]?.row === 0 && n[3] === null,
        '休みをはさんだ3個目の制限が違う');
    });
    await check(`d/g: ${mode} 消せない音の案内・別の段への置きかえ`, async () => {
      await reset(mode);
      const rows = [0, 0, 1, 0, 0];
      for (const [col, row] of rows.entries()) await cell(col, row);
      assert((await notes()).slice(0, 5).every((note, col) => note?.row === rows[col]), '消す前の配置が違う');
      await cell(2, 1); await hint('けすと おなじ 音が 3こ');
      assert((await notes())[2]?.row === 1, '真ん中の音を消せた');
      await cell(2, 2);
      assert((await notes()).slice(0, 5).every((note, col) => note?.row === (col === 2 ? 2 : rows[col])),
        '別の段への置きかえが違う');
    });
    if (!values['manual-only']) {
      await check(`e: ${mode} おまかせ30回すべて最大連続数2以下`, async () => {
        await reset(mode);
        for (let i = 0; i < 30; i++) {
          await page.locator('#autoMel').click();
          const n = await notes();
          assert(n.some(note => note && !note.rest && !note.tail), `${i + 1}回目が空`);
          const max = maxSameRun(n);
          assert(max <= 2, `${i + 1}回目の最大連続数が${max}`);
        }
      });
    }
  }
  await check('f/g: じっくりの長さ2も1音と数え、3個目を拒否する', async () => {
    await reset('jikkuri'); await setLength(2);
    await cell(0, 0); await cell(2, 0); await cell(4, 0);
    await hint('おなじ 音は 2こ まで');
    const n = await notes();
    assert(n[0]?.row === 0 && !n[0].tail && n[1]?.tail && n[1].row === 0 &&
      n[2]?.row === 0 && !n[2].tail && n[3]?.tail && n[3].row === 0 && n[4] === null && n[5] === null,
      '長さ2の音の頭・続き・3個目の制限が違う');
    assert(maxSameRun(n) === 2, '長い音の数え方が違う');
  });
  await check('h: できた！→とっておくでたいちくん版の保存鍵だけがある', async () => {
    await reset('kantan');
    for (const [col, row] of [0, 0, 1, 1].entries()) await cell(col, row);
    assert((await page.locator('#toDone').textContent()).includes('できた！'), 'できた！にならない');
    await page.locator('#toDone').click();
    await page.locator('#saveBtn').click();
    assert((await page.locator('#saveMsg').textContent()).includes('とっておいたよ'), '保存成功の案内がない');
    const keys = await page.evaluate(() => ({
      old: localStorage.getItem('ongaku-kids-v1'),
      chord: localStorage.getItem('ongaku-chord-v1'),
      current: localStorage.getItem('ongaku-kids-taichi-v1'),
    }));
    assert(keys.old === null && keys.chord === null && keys.current !== null, '保存鍵が違う');
  });
  if (originalUrl) {
    for (const mode of ['kantan', 'jikkuri']) {
      await check(`i: 元の版の${mode}は同じ段を3個置ける`, async () => {
        await reset(mode, originalUrl);
        await cell(0, 0); await cell(1, 0); await cell(2, 0);
        const n = await notes();
        assert(n.slice(0, 3).every(note => note?.row === 0 && !note.tail), '元の版で3個目が置かれない');
      });
    }
  }
} finally {
  await browser.close();
}
if (failures) process.exitCode = 1;
