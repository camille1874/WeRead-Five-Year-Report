const themes = [
  { word: '时代', persona: '时代观察者', match: /历史|政治|军事|传记|年代|官场/,
    angle: '制度与历史变迁', question: '身处变化中的人，有多少选择的余地？',
    signals: /时代|历史|制度|权力|秩序|变革|社会|选择/,
    fallback: ['当我们拖延时，生命正在流逝。', '塞涅卡《道德书简》第一封 · 据拉丁文自译'] },
  { word: '人间', persona: '人情观察者', match: /文学|小说|诗歌|艺术|影视/,
    angle: '人物的感受与日常处境', question: '换一个人的位置，同一件事会是什么样子？',
    signals: /生活|日子|孤独|记忆|往事|人心|时间|理解/,
    fallback: ['现在就带着这些问题生活吧。', '里尔克《给青年诗人的信》第四封 · 据德文自译'] },
  { word: '求索', persona: '问题追踪者', match: /经济|理财|管理|科普|哲学|心理|教育|科技/,
    angle: '解释问题的方法与尺度', question: '有没有另一种解释，能把同样的事实串起来？',
    signals: /问题|方法|思考|判断|理解|知识|学习|行动/,
    fallback: ['现在就带着这些问题生活吧。', '里尔克《给青年诗人的信》第四封 · 据德文自译'] },
  { word: '积累', persona: '兴趣探索者', match: /./,
    angle: '反复回到的阅读兴趣', question: '哪些书读过之后，过一段时间还会重新想起？',
    signals: /新年|未来|希望|继续|生活|时间|出发/,
    fallback: ['当我们拖延时，生命正在流逝。', '塞涅卡《道德书简》第一封 · 据拉丁文自译'] }
];

const themeFor = name => themes.find(theme => theme.match.test(name ?? '')) ?? themes.at(-1);

export function readingStory(years, periods, genres) {
  const annual = periods.map((period, i) => {
    const top = (period.preferCategory ?? []).filter(item => item.categoryTitle && item.readingTime > 0)
      .sort((a, b) => b.readingTime - a.readingTime).slice(0, 2);
    const books = [...new Set((period.readLongest ?? []).map(item =>
      item.book?.title || item.albumInfo?.albumInfo?.name || item.albumInfo?.name).filter(Boolean))].slice(0, 2);
    const theme = themeFor(top[0]?.categoryTitle);
    const categories = top.map(item => item.categoryTitle);
    const summary = [
      categories.length ? '阅读最集中的题材是' + categories.join('和') + '。' : '',
      books.length ? '时长榜上有' + books.map(name => '《' + name + '》').join('、') + '。' : ''
    ].join('') || '该年没有可用于提炼主题的题材或书榜明细。';
    return { year: years[i], word: !categories.length ? (books.length ? '书目' : '留白') : theme.word,
      summary, genre: categories[0] };
  });
  const trajectory = annual.filter(item => item.genre).map(item => item.year + ' 年的' + item.genre);
  const primary = genres[0]?.[0];
  const secondary = genres[1]?.[0];
  const theme = themeFor(primary);
  const busiest = periods.map((period, i) => ({ year: years[i], days: period.readDays }))
    .filter(item => Number.isFinite(item.days) && item.days > 0).sort((a, b) => b.days - a.days)[0];
  const summary = trajectory.length ? trajectory.join('、') + '，勾勒出五年的题材轨迹。' +
    '按可见题材时长汇总，' + primary + '居首。一个可以带着重读的问题是：' + theme.question :
    '现有记录不足以提炼有依据的五年关键词，可以从月度和日历回看已取得的数据。';
  return {
    years: annual, word: primary ? theme.word : '五年', theme,
    persona: primary ? theme.persona : '阅读侧写',
    summary,
    facets: [
      ['外在 · 常读什么', primary ? primary + '的可见累计时长居首。它提供了回看' + theme.angle + '的入口。' : '当前接口没有提供可比较的题材数据。'],
      ['内在 · 还看向哪里', secondary ? '紧随其后的是' + secondary + '。对照各年的首位题材，可以看到兴趣怎样在不同书目间移动。' : '可见分类较少，可以从年度书目和划线补充观察。'],
      ['本质 · 怎样读下去', busiest ? busiest.year + ' 年有 ' + busiest.days + ' 个有效阅读日，是五年中最常打开书的一年。' : '有效阅读日数据不足，暂时无法比较阅读密度。']
    ]
  };
}

const lenses = [
  ['秩序与人的选择', /时代|历史|制度|权力|秩序|社会|民意|官场/, '对读时可以留意，句中的困境有多少来自个人选择，有多少来自所处的环境。'],
  ['日常里的感受', /生活|日子|孤独|爱|记忆|悲伤|幸福|心灵|生命/, '把句子放回各自的故事里，看人物是在观察当下，还是借当下回望过去。'],
  ['思考怎样落到行动', /思考|问题|方法|判断|行动|选择|学习|求索/, '可以比较两处划线是在给出答案，还是在教人换一种方式提问。']
];

function distinctBooks(notes, limit = 2) {
  const selected = new Map();
  for (const note of notes) {
    if (!selected.has(note.id)) selected.set(note.id, note);
    if (selected.size === limit) break;
  }
  return [...selected.values()];
}

export function highlightStory(notes) {
  const byYear = new Map();
  const byBook = new Map();
  for (const note of notes) {
    const year = note.date.slice(0, 4);
    byYear.set(year, (byYear.get(year) ?? 0) + 1);
    const entry = byBook.get(note.id) ?? { title: note.title, count: 0 };
    entry.count++;
    byBook.set(note.id, entry);
  }
  const selectedYears = new Map();
  const score = note => Number(note.text.length >= 12) * 3 +
    Number(lenses.some(([, pattern]) => pattern.test(note.text)));
  const readable = notes.filter(note => note.text.length <= 300)
    .sort((a, b) => score(b) - score(a) || b.date.localeCompare(a.date));
  for (const note of readable) {
    const year = note.date.slice(0, 4);
    if (!selectedYears.has(year)) selectedYears.set(year, note);
  }
  const selectedNotes = [...selectedYears.values()].sort((a, b) => a.date.localeCompare(b.date));
  const used = new Set();
  const groups = [];
  for (const [title, pattern, reflection] of lenses) {
    const selected = distinctBooks(selectedNotes.filter(note => !used.has(note) && pattern.test(note.text)));
    if (selected.length < 2) continue;
    selected.forEach(note => used.add(note));
    groups.push({ title, reflection, notes: selected });
  }
  const extra = selectedNotes.filter(note => !used.has(note));
  if (extra.length) {
    groups.push({ title: '沿着年份回看',
      reflection: '重读当时留下的句子，看看今天还会不会在同一处停下来。', notes: extra });
  }
  return { byYear: [...byYear].sort(), byBook: [...byBook.values()].sort((a, b) => b.count - a.count).slice(0, 3), groups };
}

export function closingQuote(notes, theme) {
  const reflective = /新年|未来|希望|明天|继续|开始|愿望|相信|意义|成长|勇气|日子|生活/;
  const candidates = notes.filter(note => {
    const text = note.text.replace(/^(?:[“「])|(?:[”」])$/g, '');
    return text.length >= 8 && text.length <= 40 && /^[^。！？.!?\r\n]+[。！？.!?]$/.test(text) &&
      reflective.test(text);
  });
  const score = note => Number(theme.signals.test(note.text)) * 2 + Number(/希望|未来|明天|继续|开始/.test(note.text));
  candidates.sort((a, b) => score(b) - score(a) || b.date.localeCompare(a.date));
  const selected = candidates[0];
  if (selected) return { label: '从你的划线里选出', text: selected.text, source: '《' + selected.title + '》 · ' + selected.date };
  return { label: '沿着你的阅读主题选一句', text: theme.fallback[0], source: theme.fallback[1] };
}
