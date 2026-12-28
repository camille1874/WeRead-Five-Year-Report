import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readingStory, highlightStory, closingQuote } from './editorial.mjs';

const gateway = 'https://i.weread.qq.com/api/agent/gateway';
const version = '1.0.7';
const release = '2026.12-r4';
const home = readFile(new URL('./report.html', import.meta.url), 'utf8');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const chinaDate = date => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(date);
const duration = seconds => seconds > 0 && seconds < 60 ? '不足 1 分钟' :
  (seconds >= 3600 ? Math.floor(seconds / 3600) + ' 小时 ' : '') +
  Math.floor(seconds % 3600 / 60) + ' 分钟';
const number = value => Number.isFinite(value) && value >= 0 ? value : 0;

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function requestWeRead(key, params, fetcher) {
  let response;
  try {
    response = await fetcher(gateway, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...params, skill_version: version }),
      signal: AbortSignal.timeout(15000)
    });
    if (response.status === 401 || response.status === 403) {
      throw new RequestError(401, '微信读书拒绝了该 Key。');
    }
    if (!response.ok) throw new Error('HTTP failure');
    const payload = await response.json();
    if (!payload || typeof payload !== 'object' || payload.errcode) throw new Error('Invalid response');
    return payload;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(502, '微信读书暂时无法返回数据。请检查 Key 后重试。');
  }
}

async function query(key, year, fetcher, month) {
  const result = await requestWeRead(key, {
    api_name: '/readdata/detail', mode: month === undefined ? 'annually' : 'monthly',
    baseTime: Date.UTC(year, month ?? 0, 1) / 1000
  }, fetcher);
  if (!Number.isFinite(result.totalReadTime)) {
    throw new RequestError(502, '微信读书未返回 ' + year + ' 年的阅读时长。');
  }
  return result;
}

async function sampleHighlights(key, periods, start, cutoff, fetcher) {
  let notebooks = [];
  let incomplete = false;
  try {
    const first = await requestWeRead(key, { api_name: '/user/notebooks', count: 100 }, fetcher);
    notebooks = (first.books ?? []).filter(book => book.noteCount > 0);
    incomplete = Boolean(first.hasMore);
  } catch { incomplete = true; }
  const candidates = new Map();
  for (const p of periods) {
    for (const { book } of (p.readLongest ?? []).slice(0, 4)) {
      if (book?.bookId && book.title) candidates.set(String(book.bookId), book.title);
    }
  }
  const notebookCandidates = notebooks.sort((a, b) => b.noteCount - a.noteCount)
    .filter(item => item.bookId && item.book?.title);
  for (const item of notebookCandidates.slice(0, 12)) candidates.set(String(item.bookId), item.book.title);
  incomplete ||= notebookCandidates.some(item => !candidates.has(String(item.bookId)));
  const books = [...candidates];
  const notes = [];
  for (let i = 0; i < books.length; i += 5) {
    const batch = await Promise.allSettled(books.slice(i, i + 5).map(async ([id, title]) => {
      const payload = await requestWeRead(key, { api_name: '/book/bookmarklist', bookId: id }, fetcher);
      return (payload.updated ?? []).flatMap(note => {
        if (note.type !== 1 || typeof note.markText !== 'string' || !note.markText.trim() ||
            !Number.isFinite(note.createTime)) return [];
        const date = chinaDate(new Date(note.createTime * 1000));
        return date >= start + '-01-01' && date <= cutoff
          ? [{ id, title, text: note.markText.trim(), date }] : [];
      });
    }));
    for (const result of batch) {
      if (result.status === 'fulfilled') notes.push(...result.value);
      else incomplete = true;
    }
  }
  const unique = new Map(notes.map(note => [JSON.stringify([note.id, note.date, note.text]), note]));
  return { notes: [...unique.values()], incomplete };
}

function periodCount(period, field, label) {
  const value = period.shareInfo?.[field];
  if (Number.isFinite(value)) return value;
  const digits = period.readStat?.find(item => item.stat === label)?.counts?.match(/[\d,]+/);
  return digits ? Number(digits[0].replaceAll(',', '')) : null;
}

function collectBooks(periods) {
  const totals = new Map();
  for (const period of periods) {
    for (const item of period.readLongest ?? []) {
      const album = item.albumInfo?.albumInfo ?? item.albumInfo;
      const book = item.book ?? album ?? {};
      const title = book.title || book.name;
      if (!title) continue;
      const id = (item.book ? 'book:' : 'album:') + (book.bookId || book.albumId || title);
      const entry = totals.get(id) ?? { title, seconds: 0, url: book.readerLink || book.deepLink };
      entry.seconds += number(item.readTime);
      totals.set(id, entry);
    }
  }
  return [...totals.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 10);
}

function genreTotals(periods) {
  const totals = new Map();
  for (const period of periods) {
    for (const genre of period.preferCategory ?? []) {
      if (!genre.categoryTitle || !number(genre.readingTime)) continue;
      totals.set(genre.categoryTitle, (totals.get(genre.categoryTitle) ?? 0) + genre.readingTime);
    }
  }
  return [...totals].sort((a, b) => b[1] - a[1]);
}

function fan(year, data, max) {
  const peak = data.indexOf(Math.max(...data.map(value => value ?? -1)));
  const label = (value, i) => (i + 1) + ' 月 · ' + (value === null ? '暂无数据' : duration(value));
  const buttons = data.map((value, i) => {
    const angle = (i - 5.5) * 14;
    const height = value === null ? 0 : value / max * 73;
    return '<button type="button" style="--angle:' + angle + 'deg;--tilt:' + (-angle) +
      'deg;--height:' + height + '%" aria-pressed="' + (i === peak) +
      '" aria-label="' + year + ' 年 ' + label(value, i) + '" data-label="' + label(value, i) +
      '"><i></i><span>' + (i + 1) + '月</span></button>';
  }).join('');
  return '<article><h3>' + year + '</h3><output aria-live="polite">' +
    (peak < 0 ? '暂无数据' : label(data[peak], peak)) + '</output><div class="fan">' + buttons + '</div></article>';
}

function dailyCalendar(period, year, cutoff) {
  const records = Object.entries(period.dailyReadTimes ?? {});
  const title = '<summary>' + year + ' 年逐日记录</summary>';
  if (!records.length) return '<details>' + title + '<p>暂无逐日数据。</p></details>';
  const daily = new Map(records.map(([timestamp, seconds]) =>
    [chinaDate(new Date(Number(timestamp) * 1000)), number(seconds)]));
  const start = new Date(Date.UTC(year, 0, 1));
  const cells = Array.from({ length: (start.getUTCDay() + 6) % 7 }, () => '<i class="blank"></i>');
  let selected = '';
  for (const date = new Date(start); date.getUTCFullYear() === year; date.setUTCDate(date.getUTCDate() + 1)) {
    const iso = date.toISOString().slice(0, 10);
    if (iso > cutoff) break;
    const seconds = daily.get(iso) ?? 0;
    const level = seconds >= 3600 ? 4 : seconds >= 1800 ? 3 : seconds >= 600 ? 2 : seconds > 0 ? 1 : 0;
    const label = iso + ' · ' + duration(seconds);
    selected ||= label;
    cells.push('<i class="l' + level + '" title="' + label + '"></i>');
  }
  return '<details>' + title + '<div class="daily"><div class="heat" aria-hidden="true">' +
    cells.join('') + '</div></div><output class="daily-value" aria-live="polite">' + selected + '</output></details>';
}

function readingRhythm(periods, years, cutoff, topBook) {
  const records = new Map(periods.flatMap((period, i) =>
    Object.entries(period.dailyReadTimes ?? {}).flatMap(([timestamp, seconds]) => {
      const date = chinaDate(new Date(Number(timestamp) * 1000));
      return date.startsWith(years[i] + '-') && date <= cutoff ? [[date, number(seconds)]] : [];
    })));
  let best = null;
  let previous = null;
  let run = [];
  let longest = [];
  for (const [date, seconds] of [...records].sort(([a], [b]) => a.localeCompare(b))) {
    if (seconds > (best?.seconds ?? 0)) best = { date, seconds };
    const day = Date.parse(date);
    if (day - previous !== 86400000 || seconds < 60) run = [];
    if (seconds >= 60) run.push(date);
    if (run.length > longest.length) longest = [...run];
    previous = day;
  }
  const items = [
    ['最长可见连读', longest.length ? longest.length + ' 天 · ' + longest[0] + ' 至 ' + longest.at(-1) : '暂无可计算记录'],
    ['单日最长', best ? best.date + ' · ' + duration(best.seconds) : '暂无可计算记录'],
    ['可见书榜榜首', topBook ? '《' + topBook.title + '》 · ' + duration(topBook.seconds) : '暂无书榜数据']
  ];
  return '<div class="trio rhythm">' + items.map(([title, text]) =>
    '<article><h4>' + title + '</h4><p>' + escape(text) + '</p></article>').join('') + '</div>';
}

function renderHighlights({ notes, incomplete }) {
  if (!notes.length) return '<p>' + (incomplete
    ? '本次没有取得可展示的个人划线。部分笔记本未纳入抽样，或微信读书未返回明细。'
    : '本次查询的书目在所选五年内没有可展示的个人划线。') + '</p>';
  const story = highlightStory(notes);
  const top = story.byBook.map(book => escape(book.title) + ' ' + book.count + ' 条').join('、');
  const spread = story.byYear.map(([year, count]) => year + ' 年 ' + count + ' 条').join('，');
  const summary = '<p class="editorial">抽取到 ' + notes.length + ' 条划线，按年份分布为 ' + spread +
    '。样本里最常留下划线的是 ' + top + '。</p>';
  const groups = story.groups.map(group => '<article class="quote-group"><div><h3>' + escape(group.title) +
    '</h3><p>' + escape(group.reflection) + '</p></div><div class="quote-cards">' + group.notes.map(note =>
      '<figure><blockquote>' + escape(note.text) + '</blockquote><figcaption>《' + escape(note.title) +
      '》<br><time datetime="' + note.date + '">' + note.date + '</time></figcaption></figure>').join('') +
    '</div></article>').join('');
  return summary + (groups || '<p>样本中没有适合卡片展示的短篇幅原文。</p>') +
    '<p class="note">划线从时长榜及有划线的笔记本中抽样。每年最多展示一条完整划线，年份缺选时保留空缺。主题按原文词语匹配。' +
    (incomplete ? '部分笔记本未纳入或明细未能取得。' : '') + '样本数量与平台笔记总量采用不同口径。</p>';
}

function renderClosing(quote) {
  return '<section id="closing" class="closing"><div class="eyebrow">' + escape(quote.label) +
    '</div><h2>新年寄语</h2><blockquote>' + escape(quote.text) +
    '</blockquote><p class="closing-source">' + escape(quote.source) +
    '</p><details class="closing-editor"><summary>编辑寄语</summary><form>' +
    '<label>寄语正文<textarea rows="3" required></textarea></label>' +
    '<label>署名或出处<input type="text"></label>' +
    '<div><button type="submit">应用修改</button><button type="button" data-save-report>另存修改版 HTML</button></div>' +
    '<output role="status"></output></form></details></section>';
}

export async function buildReport(key, year, { fetcher = fetch, now = new Date() } = {}) {
  const today = chinaDate(now);
  const thisYear = Number(today.slice(0, 4));
  if (typeof key !== 'string' || !/^wrk-[A-Za-z0-9_-]{1,200}$/.test(key)) {
    throw new RequestError(400, '请输入有效格式的微信读书 Key。');
  }
  const end = year ?? thisYear;
  if (!Number.isInteger(end) || end < 2019 || end > thisYear) {
    throw new RequestError(400, 'endYear 必须是 2019 至当前年份之间的整数。');
  }
  const start = end - 4;
  const years = Array.from({ length: 5 }, (_, i) => start + i);
  const periods = await Promise.all(years.map(y => query(key, y, fetcher)));
  const cutoff = end === thisYear ? today : end + '-12-31';
  const monthly = periods.map((period, i) => {
    const bins = new Map(Object.entries(period.readTimes ?? {}).map(([timestamp, seconds]) =>
      [chinaDate(new Date(Number(timestamp) * 1000)).slice(0, 7), number(seconds)]));
    return Array.from({ length: 12 }, (_, m) => {
      const month = years[i] + '-' + String(m + 1).padStart(2, '0');
      return month > cutoff.slice(0, 7) ? null : bins.get(month) ?? (period.readTimes ? 0 : null);
    });
  });
  const rankPeriods = [];
  const highlightPeriods = [...periods];
  const unavailable = [];
  const monthlyFallback = [];
  for (let i = 0; i < periods.length; i++) {
    const p = periods[i];
    if (p.readLongest?.length || !p.totalReadTime) { rankPeriods.push(p); continue; }
    const observed = monthly[i].flatMap((seconds, m) => seconds > 0 ? [m] : []);
    const results = [];
    for (let j = 0; j < observed.length; j += 4) {
      results.push(...await Promise.allSettled(observed.slice(j, j + 4)
        .map(month => query(key, years[i], fetcher, month))));
    }
    const available = results.filter(result => result.status === 'fulfilled' && result.value.readLongest?.length);
    rankPeriods.push(...available.map(result => result.value));
    if (available.length) {
      const reading = new Map();
      for (const { value } of available) {
        for (const item of value.readLongest) {
          const id = item.book?.bookId;
          if (!id) continue;
          const existing = reading.get(id) ?? { book: item.book, readTime: 0 };
          existing.readTime += number(item.readTime);
          reading.set(id, existing);
        }
      }
      highlightPeriods[i] = { ...p, readLongest: [...reading.values()].sort((a, b) => b.readTime - a.readTime) };
    }
    if (available.length) monthlyFallback.push(years[i]);
    if (!available.length || available.length < observed.length) unavailable.push(years[i]);
  }
  const books = collectBooks(rankPeriods);
  const genres = genreTotals(periods);
  const highlights = await sampleHighlights(key, highlightPeriods, start, cutoff, fetcher);
  const editor = readingStory(years, periods, genres);
  const annualRows = periods.map((p, i) => {
    const top = genreTotals([p]).slice(0, 4);
    return '<article class="year"><strong>' + years[i] + '</strong><div><h3>' +
      escape(editor.years[i].word) + '</h3><p>' + escape(editor.years[i].summary) +
      '</p><p>' + duration(p.totalReadTime) + ' · ' + escape(p.readDays ?? '—') + ' 个有效阅读日</p></div><p>' +
      top.map(([name, seconds]) => escape(name) + ' · ' + duration(seconds)).join('<br>') + '</p></article>';
  }).join('');
  const stats = [[periods.reduce((n, p) => n + p.totalReadTime, 0), '阅读与收听', duration],
    [periods.map(p => p.readDays), '有效阅读日'],
    [periods.map(p => periodCount(p, 'finishReadingCount', '读完')), '各年读完合计'],
    [periods.map(p => periodCount(p, 'notesCount', '笔记')), '各年笔记合计']];
  const metrics = stats.map(([value, label, format]) => {
    const text = format ? format(value) : value.every(Number.isFinite) ?
      value.reduce((sum, item) => sum + item, 0).toLocaleString('zh-CN') : '暂无完整数据';
    return '<div><strong>' + text + '</strong><span>' + label + '</span></div>';
  }).join('');
  const max = Math.max(1, ...monthly.flat());
  const section = (n, title, body) => '<section id="chapter-' + n + '"><div class="eyebrow">' + n + ' / 微信读书五年报告</div><h2>' + title + '</h2>' + body + '</section>';
  const rank = books.map(b => {
    const title = escape(b.title);
    const link = typeof b.url === 'string' && /^https:\/\/weread\.qq\.com\//.test(b.url);
    return '<li><span>' + (link ? '<a href="' + escape(b.url) + '">' + title + '</a>' : title) +
      '</span><strong>' + duration(b.seconds) + '</strong></li>';
  }).join('');
  const preference = genres.slice(0, 8).map(([name, seconds]) =>
    '<li><span>' + escape(name) + '</span><strong>' + duration(seconds) + '</strong><meter min="0" max="' +
    genres[0][1] + '" value="' + seconds + '"></meter></li>').join('');
  const content = section('01', '五年总览', '<div class="metrics">' + metrics + '</div>') +
    section('02', '五年题材演化史', annualRows) +
    section('03', '五年关键词与总结', '<div class="word">' + escape(editor.word) + '</div><p class="editorial">' + escape(editor.summary) + '</p>') +
    section('04', '五年阅读侧写', '<h3 class="portrait-title">' + escape(editor.persona) + '</h3><div class="trio">' +
      editor.facets.map(([title, body]) => '<article><h4>' + escape(title) + '</h4><p>' + escape(body) + '</p></article>').join('') +
      '</div>' + readingRhythm(periods, years, cutoff, books[0])) +
    section('05', '六十个月，展开五把折扇', '<div class="fans">' +
      years.map((y, i) => fan(y, monthly[i], max)).join('') + '</div>') +
    section('06', '阅读日历', years.map((y, i) => dailyCalendar(periods[i], y, cutoff)).join('')) +
    section('07', '五年书榜与题材偏好',
      '<div class="split"><div><h3>读得最久</h3><ol class="rank">' + (rank || '<li>暂无书榜数据</li>') +
      '</ol></div><div><h3>题材偏好</h3><ul class="rank">' + (preference || '<li>暂无题材数据</li>') + '</ul></div></div>' +
      '<p class="note">书榜按各期接口返回的榜单条目累计。' +
      (monthlyFallback.length ? monthlyFallback.join('、') + ' 年改用可取得的月榜。' : '') +
      (unavailable.length ? unavailable.join('、') + ' 年的书榜数据缺失或不全。' : '') +
      '题材时长只涵盖各年接口返回的分类。笔记包括划线、书签与想法。</p>') +
    section('08', '五年划线选辑', renderHighlights(highlights)) +
    renderClosing(closingQuote(highlights.notes, editor.theme));
  const template = await home;
  const slots = {
    PERIOD: start + '—' + end + ' · 数据截至 ' + cutoff,
    CONTENT: content,
    VERSION: release
  };
  return template.replace(/<!-- REPORT_(PERIOD|CONTENT|VERSION) -->/g, (_, slot) => slots[slot]);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  const declared = Number(req.headers['content-length']);
  if (declared > 4096) throw new RequestError(413, '请求体过大。');
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new RequestError(413, '请求体过大。');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new RequestError(400, '请求体应为 JSON 对象。'); }
}

export function createReportServer(options) {
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Weread-Report-Version', release);
    try {
      if (req.method === 'GET' && req.url === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>生成微信读书五年报告</title><style>body{font:16px/1.8 system-ui;max-width:36rem;margin:12vh auto;padding:0 1rem}label{display:block}input,button{font:inherit;margin:.35em;padding:.25em}</style><h1>微信读书五年报告</h1><p>生成器 ' + release + ' · 含五年总结、划线选辑和新年寄语</p><form><label>微信读书 Key <input type="password" id="key" required autocomplete="off"></label><label>结束年份（可选） <input id="year" type="number" min="2019"></label><button>生成并下载 HTML</button><output role="status"></output></form><script>const form=document.querySelector("form"), key=document.getElementById("key"), year=document.getElementById("year"), status=form.querySelector("output"), button=form.querySelector("button");form.onsubmit=async e=>{e.preventDefault();button.disabled=true;status.textContent=" 正在查询微信读书…";try{const response=await fetch("/api/report",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key:key.value.trim(),endYear:year.value?Number(year.value):undefined})});if(!response.ok)throw Error((await response.json()).error);const url=URL.createObjectURL(await response.blob());const a=document.createElement("a");a.href=url;a.download="weread-five-year-report-' + release + '.html";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);status.textContent=" 已生成。";key.value=""}catch(error){status.textContent=" "+error.message}finally{button.disabled=false}}</script></html>');
      }
      if (req.method !== 'POST' || req.url !== '/api/report') throw new RequestError(404, '接口不存在。');
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
        throw new RequestError(415, '请使用 application/json。');
      }
      const { key, endYear } = await readJson(req);
      const html = await buildReport(key, endYear, options);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="weread-five-year-report-' + release + '.html"');
      res.end(html);
    } catch (error) {
      res.statusCode = error.status ?? 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: error.status ? error.message : '生成报告失败。' }));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.WEREAD_REPORT_PORT ?? 8787);
  createReportServer().listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
}
