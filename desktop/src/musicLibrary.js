export const musicMoods = ['搞笑', '反转', '悬疑', '虐心', '甜宠', '高燃', '古风']
export const musicLicense = 'https://creativecommons.org/licenses/by/4.0/'

export const builtInMusic = [
  ['monkeys-spinning-monkeys', 'Monkeys Spinning Monkeys', '搞笑', '卡通闹剧、出糗、捧腹大笑', 'USUAN1400011'],
  ['sneaky-snitch', 'Sneaky Snitch', '搞笑', '偷偷摸摸、装作无事、露馅', 'USUAN1100772'],
  ['scheming-weasel', 'Scheming Weasel (faster version)', '反转', '鬼点子、露馅、俏皮反转', 'USUAN1100085', 'Scheming Weasel faster'],
  ['anxiety', 'Anxiety', '悬疑', '察觉异常、搜索线索、压迫感', 'USUAN1100328'],
  ['half-mystery', 'Half Mystery', '悬疑', '职场对峙、跟踪盘查、镜头推进', 'USUAN1900009'],
  ['with-the-sea', 'With the Sea', '虐心', '离别、回忆、沉默落泪', 'USUAN1100008'],
  ['sad-trio', 'Sad Trio', '虐心', '失望转身、诀别后的空镜', 'USUAN1100089'],
  ['heartwarming', 'Heartwarming', '甜宠', '心意确认、释怀、暖场', 'USUAN1100207'],
  ['carefree', 'Carefree', '甜宠', '轻松相处、约会蒙太奇、和好', 'USUAN1400037'],
  ['prelude-and-action', 'Prelude and Action', '高燃', '对峙升级、人物登场、追逐', 'USUAN1100887'],
  ['the-complex', 'The Complex', '高燃', '反击提速、追车、硬切', 'USUAN1300025'],
  ['guzheng-city', 'Guzheng City', '古风', '古筝与鼓、入城、市集开场', 'USUAN2100001'],
  ['shenyang', 'Shenyang', '古风', '二胡与琵琶、庭院、古装日常', 'USUAN1600066'],
  ['asian-drums', 'Asian Drums', '古风', '鼓点铺陈、行军、临战', 'USUAN1100396'],
].map(([id, title, mood, use, isrc, filename = title]) => ({
  title, mood, use,
  artist: 'Kevin MacLeod',
  source: `https://incompetech.com/music/royalty-free/index.html?isrc=${isrc}`,
  url: `/music-library/${id}.mp3`,
  download: `https://incompetech.com/music/royalty-free/mp3-royaltyfree/${encodeURIComponent(filename)}.mp3`,
}))

const shortDramaPlaylist = 'https://m.douyin.com/qishui/playlist/7472935564443158579'
export const referenceMusic = [
  ['Monkeys Spinning Monkeys', 'Kevin MacLeod', '搞笑', '夸张出糗、无厘头反应', 'https://www.bilibili.com/video/BV1mU7KzREWH/'],
  ['小猫坏事做尽×Try', 'Dr.Phonk', '搞笑', '恶作剧得手、装无辜、洋洋得意', 'https://www.kugou.com/mixsong/doif1u63.html'],
  ['悬溺', '葛东琪', '反转', '深情铺垫、荒诞反差、告白揭晓', 'https://www.douyin.com/qishui/song/7130173337406212097'],
  ['囚笼', '北千川', '反转', '重生、身份亮相、剧情揭底', 'https://www.kugou.com/mixsong/d4sc3fa8.html'],
  ['太奶奶驾到', 'ChoCo', '反转', '错位身份、长辈压场，《十八岁太奶奶驾到，重整家族荣耀》主题曲', 'https://music.apple.com/us/song/1848288686'],
  ['这剧情太过于俗套（氛围DJ版）', 'DJ林沐沐', '反转', '情绪急转、冷场后的自嘲', 'https://www.kugou.com/mixsong/f5juej65.html'],
  ['短剧bgm紧张撕扯2', '星飞熙元音乐', '悬疑', '职场逼问、误会升级、翻证据', shortDramaPlaylist],
  ['短剧影视 紧张弦乐', '孙昊哲Kj', '悬疑', '发现线索、冲突将起', shortDramaPlaylist],
  ['短剧bgm探索紧张1', '漫森', '悬疑', '调查、搜索、发现异常', shortDramaPlaylist],
  ['短剧bgm紧张悬疑1', '漫森影业', '悬疑', '对质前铺垫、开门前留悬念', shortDramaPlaylist],
  ['海与你（破碎版）', '小平音乐', '虐心', '离别、误会后的独处', 'https://www.kugou.com/mixsong/e5ewr40d.html'],
  ['说晚安别说再见', '孟梓', '虐心', '暧昧告别，短剧《聂小倩的白日梦》插曲', shortDramaPlaylist],
  ['清醒地沉溺', '关芯、任运杰', '虐心', '暧昧拉扯、欲言又止，《钓饵》主题曲', 'https://music.apple.com/us/album/清醒地沉溺-钓饵-短剧主题曲/6802909526?i=6802909527'],
  ['若要走', '何乾樑', '虐心', '分开、回忆，《千禧情缘》主题曲', shortDramaPlaylist],
  ['白日梦', '林小宅', '甜宠', '青涩相遇，短剧《月光下的恋爱法则》片头曲', shortDramaPlaylist],
  ['时光告白', '肖慕尘', '甜宠', '重逢、回忆初见，《千禧情缘》情感主题曲', shortDramaPlaylist],
  ['三杯甜', '李佳莹', '甜宠', '轻喜剧收尾，《谁的三杯鸡》片尾曲', 'https://music.apple.com/us/album/三杯甜-谁的三杯鸡-短剧片尾曲/6793782800?i=6793782812'],
  ['樱花草（恋人怀中樱花草）', 'DJ阿智、DJ阿布、yiyi林淑怡', '甜宠', '初见、约会、快乐卡点', 'https://www.kugou.com/mixsong/fee86s15.html'],
  ['刀枪炮8.0（硬曲）', '我期待的不是你、割舍.、柠檬叉', '高燃', '亮底牌、反击、重拍卡点', 'https://www.kugou.com/mixsong/frrwyd58.html'],
  ['宽肩窄腰（反派BGM）', '耳朵温柔乡', '高燃', '反派出场、镜头推近、压场', 'https://www.kugou.com/mixsong/epw3bn93.html'],
  ['Life Struggle（超燃宿命版）', 'Thalya万', '高燃', '宿命对决、翻盘预告', 'https://www.kugou.com/mixsong/ee5kpvd2.html'],
  ['劫', '失恋的思绪', '古风', '宿命、诀别、古装反转', 'https://www.kugou.com/mixsong/ejf6y540.html'],
  ['水龙吟（国风纯音乐）', '幻音摆渡人、Thalya万', '古风', '武侠登场、气势铺垫', 'https://www.kugou.com/mixsong/fq158re9.html'],
  ['你若是镜花水月', '彭天瑞、唐七七', '古风', '古装暧昧、诙谐婚恋，《冷面侯爷反差萌，独宠作精继室啦》主题曲', 'https://music.apple.com/us/album/你若是镜花水月-短剧-冷面侯爷反差萌-独宠作精继室啦-主题曲-single/6800642859'],
  ['化瓷（伴奏）', 'Chun Ke、Xinyi Pan、Young Vision Culture', '古风', '古装情感对白，《情起御龙归》主题曲伴奏', 'https://music.apple.com/us/song/1807741652'],
].map(([title, artist, mood, use, source]) => ({ title, artist, mood, use, source }))
