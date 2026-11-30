/**
 * 同人图鉴十万级全库 · 绿灯动态联动脚本 v2.6.2（酒馆助手 + 智绘姬 st-chatu8）
 * 兼容：标准 SillyTavern (1.13.0+) 与 TT酒馆 (TauriTavern 桌面/Android/iOS)
 * v1.4 升级：
 *   1. 悬浮球三态自由隐藏：贴边极细微条 / 可拖动磨砂小胶囊 / 完全隐藏（同步注册酒馆魔棒扩展菜单 + 快速回复栏按钮）
 *   2. 5,972 部作品自动精准分类：中英文搜作品、按作品浏览/手动中转、支持锁定「仅扫指定作品」作用域
 *   3. 一卷增量合并去重：直接导入标准酒馆世界书 JSON 或数据包 JSON，自动按 ctag / 角色名去重扩展，并支持导出当前全库备份
 *   4. 全新现代扁平三标签页前端（极简浅色默认，支持一键切深色夜间）
 */

(() => {
  'use strict';

  const SCRIPT_ID = 'st_fanwork_greenlight_v1';
  const SCRIPT_VERSION = 'v2.6.2';
  const RELAY_BOOK_NAME = '【同人图鉴_动态绿灯】';
  const DB_NAME = 'ST_Fanwork_Greenlight_DB';
  const DB_VERSION = 2;
  const DB_STORE = 'packs';
  const DB_KEY = 'main_pack';
  const DB_BACKUP_KEY = 'backup_pack';
  const DB_HOT_KEY = 'hot_pack';
  const DB_CHUNK_STORE = 'content_chunks';
  const CHUNK_SIZE = 500;
  const PACK_SCHEMA_VERSION = 2;
  const CFG_VERSION = 2;
  const CFG_KEY = 'st_fanwork_greenlight_cfg_v1';
  const BUTTON_NAME = '图鉴绿灯';
  // ★ 作者发 DC 前只需把下面改成你的 GitHub manifest.json 链接（支持 raw.githubusercontent.com 或 jsDelivr 直链）
  const DEFAULT_MANIFEST_URL = 'https://raw.githubusercontent.com/oju706/fanwork-atlas/main/manifest.json';

  const topWin = (() => {
    try {
      return window.parent && window.parent.document ? window.parent : window;
    } catch {
      return window;
    }
  })();
  const topDoc = topWin.document;
  const isTauriTavern = Boolean(topWin.__TAURITAVERN__);

  const DEFAULT_CFG = {
    enabled: true,
    scanRole: 'assistant',
    scanDepth: 1,
    maxEntries: 12,
    autoSelectBook: true,
    syncKnowledgeBase: true,
    floatMode: 'edge',      // 'edge' 贴边微条 | 'pill' 扁平胶囊 | 'hidden' 完全隐藏
    floatTopPct: 74,        // 悬浮球纵向位置百分比 (12~88)
    theme: 'light',         // 'light' 浅色 | 'dark' 深色
    fontScale: 'auto',      // 字体缩放：'auto'(按屏幕比例) | 0.9 | 1 | 1.12 | 1.25
    skin: 'prichan-subtle', // 'prichan-subtle' 美妙私货低调版 | 'prichan-live' 美妙频道致敬版
    showToast: true,
    cleanText: true,
    smartSkinFilter: true,
    skipGreeting: true,     // 多楼层时跳过第 0 楼开场白，防止回退误扫第一楼
    cfgVersion: CFG_VERSION,
    scopeWorks: [],         // 空数组=全库作品；非空=仅扫描指定 wtag 列表
    pinnedIds: [],          // 稳定主键 ID（ctag::name），跨版本更新/重排永不串位
    blockedIds: [],         // 手动关掉的无关/误触发角色稳定主键 ID
    manifestUrl: DEFAULT_MANIFEST_URL,
    legacyPinnedIndices: [],// 仅用于从 v1.4 自动迁移一次
    enableOutfits: true,    // 启用独立服装区
    outfitAutoTrigger: false,// 服装区默认手动中转防误触，开启后允许正文关键词触发
    maxOutfits: 6,          // 服装区独立上限（不占角色名额）
    pinnedOutfitIds: [],    // 手动穿上的专属服装稳定 ID（otag::name）
    diyOverrides: {},       // DIY 覆盖修改：{ [cid]: { name, keys, sec, content } }（云端更新永不丢失）
    diyCustomChars: [],     // DIY 自建角色：[{ cid, name, workCn, wtag, keys, sec, content }]
  };

  let cfg = loadCfg();
  let packMeta = null;
  let records = [];         // Array<[name, keys, sec, content, flags, volIdx]>
  let outfits = [];         // Array<[name, keys, sec, content, flags, wtag, cat, workCn]>
  let outfitIds = [];       // string[] canonical IDs aligned with outfits
  let outfitIdToIdx = new Map();
  let outfitHaystack = [];  // 预计算服装检索串
  let selectedOutfitCat = 'all';
  let outfitPage = 1;
  const OUTFIT_PAGE_SIZE = 20;
  let outfitSearchTimer = null;
  let lastMatchedOutfits = [];
  let activeBatchMode = false;
  let activeSelIds = new Set();
  let blockedBatchMode = false;
  let blockedSelIds = new Set();
  let lastBlockedFloorHits = [];
  let lastBatchUndo = null;
  let isHotSplitMode = false;
  let lastLoadedPackRef = null;
  let baseRecordCount = 0;
  let legacyMigrateTimer = null;
  let dbWriteEpoch = 0;
  let isDestroyed = false;
  let chatSessionEpoch = 0;
  let importLockPromise = Promise.resolve();
  function withImportLock(fn) {
    const run = importLockPromise.then(() => fn(), () => fn());
    importLockPromise = run.catch(() => {});
    return run;
  }
  const contentCache = new Map();
  let scanWorker = null;
  let scanWorkerReady = false;
  let scanWorkerReqId = 0;
  let scanWorkerInitTimer = null;
  let indexVersion = 0;
  const scanWorkerPending = new Map();
  const perfStats = {
    idbLoadMs: 0,
    buildIndexMs: 0,
    buildPhases: '',
    haystackMs: 0,
    lastWorkRenderMs: 0,
    lastWorkPageMs: 0,
    lastCharRenderMs: 0,
    lastScanMs: 0,
    lastScanCandidates: 0,
    fpsActive: false,
    fpsNow: 0,
    fpsMin: 999,
    maxFrameMs: 0,
    drop16: 0,
    drop33: 0,
    longTasks: 0,
    fpsRafId: 0,
  };
  try {
    if (typeof topWin.PerformanceObserver === 'function') {
      const po = new topWin.PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.duration >= 50) perfStats.longTasks++;
        }
      });
      po.observe({ entryTypes: ['longtask'] });
    }
  } catch {}
  let renderOutfitTab = () => {};
  let openDiyEditor = () => {};
  let bigramMap = new Map();
  let scanStamp = new Uint32Array(0);
  let scanEpoch = 0;
  let searchHaystackBuilt = false;
  const wholeWordReCache = new Map();
  let shortList = [];
  let uniqueBaseFullNames = new Set(); // 全库唯一且>=3汉字的本体全名（免强求作品名sec直通触发）
  const GENERIC_FULLNAME_BLOCK = new Set([
    '流浪者','开拓者','旅行者','漂泊者','指挥官','管理员','制作人','审神者','魔法少女',
    '圣骑士','大魔法师','机器人','女主角','男主角','学生会长','大小姐','骑士团长','黑衣人',
    '神秘人','吸血鬼','堕天使','大天使','美少女','女忍者','小恶魔','召唤师','冒险者',
    '驯兽师','阴阳师','驱魔师','赏金猎人','雇佣兵','暗杀者','狙击手','炼金术士','占星术士',
    '司令官','女高中生','小学生','中学生','大学生','上班族','服务员','调酒师','设计师',
    '漫画家','小说家','科学家','青梅竹马','未婚妻','未婚夫','史莱姆','哥布林','兔女郎',
    '机械人','外星人','超能力者','时空旅者','守墓人','引路人','守门人','观察者','记录者',
    '执行官','审判官','仲裁者','老板娘','服务生','快递员','外卖员','程序员','飞行员',
    '宇航员','潜水员','消防员','救生员','运动员','拳击手','魔术师','占卜师','药剂师',
    '锻造师','工程师','建筑师','摄影师','吉他手','贝斯手','键盘手','小提琴手','钢琴家',
    '大提琴手','指挥家','作曲家','作词家','经纪人','主持人','解说员','训练员','饲养员',
    '甜点师','面包师','咖啡师','茶艺师','花艺师','牧羊人','吟游诗人','死灵法师','狂战士',
    '弓箭手','飞行兵','装甲兵','特种兵','不良少年','不良少女','天然呆','中二病'
  ]);
  let workCatalog = [];     // Array<{ wtag, cnLabel, count, indices, searchStr }>
  let workByTag = new Map();// Map<wtag, workObj>
  let recordWorkTag = [];   // string[] aligned with records
  let recordIds = [];       // string[] canonical IDs aligned with records
  let idToIdx = new Map();  // Map<canonicalId, number>
  let hasBackup = false;
  let selectedWorkTag = ''; // 当前作品库 tab 选中的作品 wtag（空=全部）
  let selectedFranchiseId = ''; // 当前钻取的大系列 ID（空=顶层广场，非空=大系列下属小作品）
  const FRANCHISE_RULES = [
    { id: 'ultraman', label: '奥特曼系列', re: /^(?:shin_)?ultraman(?:$|_)/i },
    { id: 'kamen_rider', label: '假面骑士系列', re: /^(?:shin_)?kamen_rider(?:$|_)/i },
    { id: 'super_sentai', label: '超级战队系列', re: /(?:^super_sentai$|_sentai_)/i },
    { id: 'precure', label: '光之美少女系列', re: /(?:precure|pretty_cure)/i },
    { id: 'yugioh', label: '游戏王系列', re: /^yu[-_]gi[-_]oh/i },
    { id: 'gundam', label: '机动战士高达系列', re: /(?:^gundam|mobile_suit_gundam|_gundam$|char's_counterattack|g_no_reconguista)/i },
    { id: 'fate', label: 'Fate / 型月系列', re: /^(?:fate\/|tsukihime|kara_no_kyoukai|mahoutsukai_no_yoru)/i },
    { id: 'idolmaster', label: '偶像大师系列', re: /(?:idolmaster|idolm@ster)/i },
    { id: 'lovelive', label: 'Love Live! 系列', re: /^love_live/i },
    { id: 'final_fantasy', label: '最终幻想系列', re: /^final_fantasy/i },
    { id: 'fire_emblem', label: '火焰纹章系列', re: /^fire_emblem/i },
    { id: 'digimon', label: '数码宝贝系列', re: /^digimon/i },
    { id: 'pokemon', label: '宝可梦系列', re: /^pokemon/i },
    { id: 'resident_evil', label: '生化危机系列', re: /^resident_evil/i },
    { id: 'atelier', label: '炼金工房系列', re: /^atelier_/i },
    { id: 'persona_smt', label: '女神异闻录 / 真女神转生', re: /^(?:persona|shin_megami_tensei|megami_tensei)/i },
    { id: 'trails', label: '英雄传说 / 轨迹系列', re: /^(?:eiyuu_densetsu|trails_)/i },
    { id: 'bang_dream', label: 'BanG Dream! 系列', re: /^bang_dream/i },
    { id: 'pretty_series', label: '美妙系列（美妙天堂/频道/旋律）', re: /^(?:pripara|prichan|pretty_rhythm|kiratto_pri|waccha_primagi|himitsu_no_aipri|idol_land_pripara)/i },
    { id: 'aikatsu', label: '偶像活动系列', re: /^aikatsu/i },
  ];
  function getFranchiseInfo(wtag, metaFranchise = '') {
    if (metaFranchise && typeof metaFranchise === 'string') {
      const sep = metaFranchise.indexOf('::');
      if (sep > 0) return { id: metaFranchise.slice(0, sep), label: metaFranchise.slice(sep + 2) };
      const byId = FRANCHISE_RULES.find((r) => r.id === metaFranchise);
      if (byId) return byId;
      return { id: metaFranchise, label: metaFranchise };
    }
    for (let i = 0; i < FRANCHISE_RULES.length; i++) {
      if (FRANCHISE_RULES[i].re.test(wtag)) return FRANCHISE_RULES[i];
    }
    return null;
  }
  const RE_CN_WORKS = /^(?:genshin_impact|honkai|arknights|azur_lane|azur_promilia|girls'?_frontline|wuthering_waves|zenless_zone_zero|punishing:?_gray_raven|reverse:?_?1999|path_to_nowhere|identity_v|neverness_to_everness|snowbreak|strinova|ash_echoes|tower_of_fantasy|mo_dao_zu_shi|tian_guan_ci_fu|scissor_seven|link_click|black_myth|naraka|onmyoji|aether_gazer|neural_cloud|love_and_deepspace|tears_of_themis|mr_love|shining_nikki|infinity_nikki|love_nikki|food_fantasy|morimens|gfl2|honor_of_kings)/i;
  const RE_KR_WORKS = /^(?:blue_archive|goddess_of_victory:?_nikke|nikke|limbus_company|library_of_ruina|lobotomy_corporation|project_moon|brown_dust|epic_seven|guardian_tales|counter:?_?side|ragnarok_online|elsword|maplestory|dungeon_fighter_online|closers|trickcal|destiny_child|last_origin|soulworker|lost_ark|solo_leveling|tower_of_god|stellar_blade|eternal_return|djmax|cookie_run|magna_carta|lineage|black_desert)/i;
  const RE_WEST_WORKS = /^(?:league_of_legends|arcane|overwatch|valorant|dota_2|apex_legends|world_of_warcraft|warcraft|diablo|starcraft|hearthstone|warhammer|baldur'?s_gate|cyberpunk_2077|the_witcher|undertale|deltarune|hollow_knight|team_fortress|half-life|portal|left_4_dead|minecraft|fortnite|roblox|skullgirls|shantae|rwby|hazbin_hotel|helluva_boss|my_little_pony|gravity_falls|adventure_time|steven_universe|the_owl_house|amphibia|avatar:_the_last_airbender|teen_titans|dc_comics|marvel|star_wars|disney|pixar|dreamworks|mass_effect|dragon_age|the_elder_scrolls|skyrim|fallout|doom|halo|god_of_war|the_last_of_us|uncharted|grand_theft_auto|red_dead|assassin'?s_creed|rainbow_six|borderlands|bioshock|dishonored|hades|celeste|cuphead|five_nights_at_freddy|omori|ddlc|doki_doki_literature_club|friday_night_funkin)/i;
  // -------------------- v2.6.2 外挂式作品细化分类与形态聚合引擎（懒编译 + LRU 5部缓存） --------------------
  const DEFAULT_WORK_TAXONOMY = {
    'bang_dream!': {
      facets: [{
        id: 'band',
        name: '乐队',
        groups: {
          "Poppin'Party": ['toyama_kasumi', 'hanazono_tae', 'ushigome_rimi', 'yamabuki_saya', 'yamabuki_saaya', 'ichigaya_arisa'],
          'Afterglow': ['mitake_ran', 'aoba_moca', 'uehara_himari', 'udagawa_tomoe', 'hazawa_tsugumi'],
          'Pastel*Palettes': ['maruyama_aya', 'hikawa_hina', 'shirasagi_chisato', 'yamato_maya', 'wakamiya_eve'],
          'Roselia': ['minato_yukina', 'hikawa_sayo', 'imai_lisa', 'udagawa_ako', 'shirokane_rinko'],
          'Hello, Happy World!': ['tsurumaki_kokoro', 'seta_kaoru', 'kitazawa_hagumi', 'matsubara_kanon', 'okusawa_misaki', 'michelle'],
          'Morfonica': ['kurata_mashiro', 'kirigaya_toko', 'hiromachi_nanami', 'futaba_tsukushi', 'yashio_rui'],
          'RAISE A SUILEN': ['wakana_rei', 'asahi_rokka', 'sato_masuki', 'nyubara_reona', 'tamade_chiyu', 'layer', 'lock', 'masking', 'pareo', 'chu2'],
          'MyGO!!!!!': ['takamatsu_tomori', 'chihaya_anon', 'kaname_raana', 'nagasaki_soyo', 'shiina_taki'],
          'Ave Mujica': ['togawa_sakiko', 'wakaba_mutsumi', 'misumi_uika', 'yahata_umiri', 'yuutenji_nyamu', 'oblivionis', 'mortis', 'doloris', 'timoris', 'amoris'],
        }
      }],
      personas: [
        { name: '丰川祥子', match: ['togawa_sakiko', 'oblivionis'] },
        { name: '若叶睦', match: ['wakaba_mutsumi', 'mortis'] },
        { name: '三角初华', match: ['misumi_uika', 'doloris'] },
        { name: '八幡海铃', match: ['yahata_umiri', 'timoris'] },
        { name: '祐天寺若麦', match: ['yuutenji_nyamu', 'amoris'] },
        { name: '奥泽美咲', match: ['okusawa_misaki', 'michelle'] },
      ]
    },
    'one_piece': {
      facets: [{
        id: 'faction',
        name: '势力',
        groups: {
          '草帽一伙': ['monkey_d._luffy', 'roronoa_zoro', 'nami', 'usopp', 'sanji', 'tony_tony_chopper', 'nico_robin', 'franky', 'brook', 'jinbe', 'nefertari_vivi'],
          '海军': ['sakazuki', 'akainu', 'borsalino', 'kizaru', 'kuzan', 'aokiji', 'issho', 'fujitora', 'aramaki', 'monkey_d._garp', 'sengoku', 'smoker', 'tashigi', 'koby', 'helmeppo', 'hina', 'tsuru', 'hibari', 'doll'],
          '四皇与海贼团': ['shanks', 'uta', 'marshall_d._teach', 'edward_newgate', 'marco', 'portgas_d._ace', 'kaido', 'kaidou', 'yamato', 'king', 'queen', 'ulti', 'page_one', 'black_maria', 'charlotte_linlin', 'charlotte_katakuri', 'charlotte_pudding', 'charlotte_smoothie', 'buggy', 'benn_beckman'],
          '七武海': ['dracule_mihawk', 'boa_hancock', 'donquixote_doflamingo', 'crocodile', 'bartholomew_kuma', 'gecko_moria', 'perona', 'trafalgar_law', 'edward_weevil'],
          '革命军': ['monkey_d._dragon', 'sabo', 'koala', 'emporio_ivankov', 'belo_betty', 'jewelry_bonney', 'karasu', 'morley', 'lindbergh'],
          '超新星 / 和之国': ['eustass_kid', 'killer', 'scratchmen_apoo', 'basil_hawkins', 'capone_bege', 'x_drake', 'urouge', 'kozuki_oden', 'kouzuki_oden', 'kozuki_hiyori', 'kouzuki_hiyori', 'kozuki_momonosuke', 'kouzuki_momonosuke', 'kikunojo', 'carrot', 'wanda'],
          '世界政府 / CP': ['rob_lucci', 'kaku', 'kalifa', 'stussy', 'vegapunk', 'lilith', 'york', 'atlas', 'shaka', 'imu', 'nerona_imu', 'shirley'],
        }
      }]
    },
    'genshin_impact': {
      facets: [
        {
          id: 'nation',
          name: '国度',
          groups: {
            '蒙德': ['venti', 'jean', 'diluc', 'klee', 'kaeya', 'lisa', 'amber', 'barbara', 'fischl', 'mona', 'albedo', 'eula', 'sucrose', 'noelle', 'bennett', 'razor', 'diona', 'rosaria', 'mika'],
            '璃月': ['zhongli', 'ningguang', 'keqing', 'ganyu', 'xiao', 'hu_tao', 'shenhe', 'yelan', 'baizhu', 'xianyun', 'xiangling', 'xingqiu', 'chongyun', 'beidou', 'xinyan', 'yanfei', 'yun_jin', 'yaoyao', 'gaming', 'qiqi', 'lan_yan'],
            '稻妻': ['raiden_shogun', 'yae_miko', 'kamisato_ayaka', 'kamisato_ayato', 'kaedehara_kazuha', 'yoimiya', 'sangonomiya_kokomi', 'arataki_itto', 'kuki_shinobu', 'kujou_sara', 'gorou', 'thoma', 'sayu', 'shikanoin_heizou', 'kirara', 'chiori', 'yumemizuki_mizuki'],
            '须弥': ['nahida', 'alhaitham', 'cyno', 'nilou', 'tighnari', 'dehya', 'wanderer', 'scaramouche', 'collei', 'dori', 'candace', 'layla', 'faruzan', 'kaveh', 'sethos'],
            '枫丹': ['furina', 'neuvillette', 'navia', 'clorinde', 'arlecchino', 'wriothesley', 'lyney', 'lynette', 'freminet', 'charlotte', 'chevreuse', 'chiori', 'sigewinne', 'emilie', 'escoffier'],
            '纳塔': ['mavuika', 'mualani', 'kinich', 'kachina', 'xilonen', 'chasca', 'ororon', 'citlali', 'iansan', 'varesa', 'ifa'],
            '至冬 / 旅人': ['lumine', 'aether', 'paimon', 'tartaglia', 'arlecchino', 'columbina', 'sandrone', 'signora', 'dottore', 'capitano', 'pantalone', 'dainsleif', 'skirk'],
          }
        },
        {
          id: 'element',
          name: '神之眼',
          groups: {
            '火': ['diluc', 'klee', 'hu_tao', 'yoimiya', 'amber', 'xiangling', 'bennett', 'xinyan', 'yanfei', 'thoma', 'dehya', 'lyney', 'chevreuse', 'gaming', 'arlecchino', 'mavuika'],
            '水': ['furina', 'neuvillette', 'yelan', 'sangonomiya_kokomi', 'kamisato_ayato', 'nilou', 'mona', 'tartaglia', 'barbara', 'xingqiu', 'candace', 'sigewinne', 'mualani'],
            '雷': ['raiden_shogun', 'yae_miko', 'keqing', 'cyno', 'clorinde', 'fischl', 'beidou', 'razor', 'lisa', 'kujou_sara', 'kuki_shinobu', 'dori', 'sethos', 'ororon', 'varesa', 'iansan'],
            '草': ['nahida', 'alhaitham', 'tighnari', 'baizhu', 'emilie', 'kinich', 'collei', 'yaoyao', 'kaveh', 'kirara'],
            '冰': ['ganyu', 'kamisato_ayaka', 'eula', 'shenhe', 'wriothesley', 'citlali', 'qiqi', 'kaeya', 'chongyun', 'diona', 'rosaria', 'layla', 'mika', 'freminet', 'charlotte', 'escoffier', 'skirk'],
            '风': ['venti', 'kaedehara_kazuha', 'xiao', 'jean', 'wanderer', 'xianyun', 'chasca', 'sucrose', 'sayu', 'shikanoin_heizou', 'faruzan', 'lynette', 'lan_yan', 'yumemizuki_mizuki', 'ifa'],
            '岩': ['zhongli', 'albedo', 'arataki_itto', 'navia', 'chiori', 'xilonen', 'ningguang', 'noelle', 'gorou', 'yun_jin', 'kachina'],
          }
        }
      ]
    },
    'blue_archive': {
      facets: [{
        id: 'school',
        name: '学院',
        groups: {
          '阿拜多斯': ['shiroko', 'hoshino', 'serika', 'nonomi', 'ayane'],
          '歌赫娜': ['hina', 'ako', 'iori', 'chinatsu', 'aru', 'mutsuki', 'kayoko', 'haruka', 'haruna', 'junko', 'izumi', 'akari', 'fuuka', 'juri', 'sena', 'iroha', 'makoto', 'ibuki', 'kasumi', 'megu', 'kirara', 'erica', 'erika'],
          '圣三一': ['hifumi', 'azusa', 'hanako', 'koharu', 'nagisa', 'mika', 'seia', 'tsurugi', 'hasumi', 'mashiro', 'ichika', 'mari', 'sakurako', 'hinata', 'mine', 'hanae', 'serina', 'ui', 'shimiko', 'kazusa', 'natsu', 'yoshimi', 'airi', 'reisa', 'suzumi'],
          '千年科技': ['yuuka', 'noa', 'koyuki', 'rio', 'neru', 'asuna', 'karin', 'akane', 'toki', 'aris', 'momoi', 'midori', 'yuzu', 'hibiki', 'utaha', 'kotori', 'maki', 'chihiro', 'hare', 'kotama', 'sumire', 'eimi', 'himari'],
          '百鬼夜行': ['wakamo', 'izuna', 'michiru', 'tsukuyo', 'tsubaki', 'mimori', 'kaede', 'chise', 'shizuko', 'pina', 'umika', 'niya', 'kaho', 'yukari', 'renge', 'kikyou', 'nagusa'],
          '山海经': ['shun', 'kokona', 'kisaki', 'mina', 'rumi', 'reijo', 'saya'],
          '赤冬': ['cherino', 'marina', 'tomoe', 'nodoka', 'shigure', 'meru', 'momiji', 'minori'],
          '瓦尔基里 / SRT': ['kanna', 'kirino', 'fubuki', 'miyako', 'saki', 'moe', 'miyu'],
          '阿里乌斯': ['saori', 'atsuko', 'misaki', 'hiyori'],
          '联邦学生会 / 其他': ['arona', 'plana', 'rin', 'momoka', 'ayumu', 'kaya', 'aoi', 'sora'],
        }
      }],
      personas: [
        { name: '砂狼白子', match: ['shiroko'] },
        { name: '小鸟游星野', match: ['hoshino'] },
        { name: '空崎日奈', match: ['hina'] },
      ]
    },
    'fate/grand_order': {
      facets: [{
        id: 'class',
        name: '职阶',
        groups: {
          'Saber': ['re:(?:^|_)saber(?:_|$)|剑阶|artoria_pendragon_\\(fate\\)|nero_claudius|okita_souji_\\(fate\\)|mordred|miyamoto_musashi_\\(fate\\)|senji_muramasa|barghest|ibuki_douji'],
          'Archer': ['re:(?:^|_)archer(?:_|$)|弓阶|gilgamesh|emiya|ishtar_\\(fate\\)|atalante|chloe_von_einzbern|baobhan_sith|sei_shounagon|super_orion|oda_nobunaga'],
          'Lancer': ['re:(?:^|_)lancer(?:_|$)|枪阶|scathach_\\(fate\\)|cu_chulainn|ereshkigal|melusine|karna|brynhildr|tamamo_no_mae_\\(lancer\\)|caenis|percival'],
          'Rider': ['re:(?:^|_)rider(?:_|$)|骑阶|medusa|ushiwakamaru|astolfo|iskandar|ozymandias|medb|habetrot|leonardo_da_vinci'],
          'Caster': ['re:(?:^|_)caster(?:_|$)|术阶|artoria_caster|merlin|tamamo_no_mae_\\(fate\\)|zhuge_liang|skadi|nitocris_\\(fate\\)|anastasia|illyasviel|miss_crane'],
          'Assassin': ['re:(?:^|_)assassin(?:_|$)|杀阶|jack_the_ripper|koyanskaya|(?<![a-z])kama(?:_|$)|shuten_douji|hassan|charlotte_corday|huyan_zhuo'],
          'Berserker': ['re:(?:^|_)berserker(?:_|$)|狂阶|morgan_\\(fate\\)|morgan_le_fay|minamoto_no_raikou|ibaraki_douji|heracles|kiyohime|florence_nightingale|sen_no_rikyu|louhi'],
          'Ruler / Avenger': ["re:(?:^|_)ruler(?:_|$)|(?:^|_)avenger(?:_|$)|jeanne_d'arc|sherlock_holmes|himiko|edmond_dantes|space_ishtar|taira_no_kagekiyo|nitocris_alter|count_of_monte_cristo"],
          'Extra 特殊职阶': ['re:alter_ego|foreigner|pretender|moon_cancer|shielder|beast|mash_kyrielight|bb_\\(fate\\)|bb_dubai|abigail_williams|katsushika_hokusai|oberon|meltryllis|meltlilith|passionlip|sessyoin_kiara|archetype|draco|tiamat|kukulkan'],
        }
      }],
      personas: [
        { name: '阿尔托莉雅', match: ['artoria_pendragon', 'artoria_caster', 'mysterious_heroine_x', 'altria', 'saber_alter'] },
        { name: '贞德', match: ["jeanne_d'arc", 'metatron_jeanne'] },
        { name: '尼禄', match: ['nero_claudius', 'queen_draco', "sodom's_beast/draco"] },
        { name: '玉藻前', match: ['tamamo_no_mae'] },
        { name: '高扬斯卡娅', match: ['koyanskaya'] },
        { name: '伊什塔尔', match: ['ishtar', 'space_ishtar'] },
        { name: '艾蕾什基伽尔', match: ['ereshkigal'] },
        { name: '斯卡哈', match: ['scathach_(fate)', 'scathach_(swimsuit', 'scathach_(piercing'] },
        { name: '斯卡哈·斯卡蒂', match: ['scathach_skadi', 'scathach-skadi'] },
        { name: '冲田总司', match: ['okita_souji', 'okita_j_souji'] },
        { name: 'BB', match: ['bb_(fate)', 'bb_(swimsuit', 'bb_dubai'] },
        { name: '梅尔特莉莉丝', match: ['meltryllis', 'meltlilith'] },
      ]
    }
  };

  function getWorkTaxonomyDef(wtag) {
    if (!wtag) return null;
    if (packWorkTaxonomy && packWorkTaxonomy[wtag]) return packWorkTaxonomy[wtag];
    if (DEFAULT_WORK_TAXONOMY[wtag]) return DEFAULT_WORK_TAXONOMY[wtag];
    const lw = String(wtag).toLowerCase();
    if (lw.startsWith('bang_dream!')) return (packWorkTaxonomy && packWorkTaxonomy['bang_dream!']) || DEFAULT_WORK_TAXONOMY['bang_dream!'];
    if (lw.startsWith('one_piece')) return (packWorkTaxonomy && packWorkTaxonomy['one_piece']) || DEFAULT_WORK_TAXONOMY['one_piece'];
    if (lw.startsWith('fate/')) return (packWorkTaxonomy && packWorkTaxonomy['fate/grand_order']) || DEFAULT_WORK_TAXONOMY['fate/grand_order'];
    return null;
  }

  function matchTaxonomyPattern(pat, ctagLower, cnLower) {
    if (!pat) return false;
    if (pat.startsWith('re:')) {
      try {
        const re = new RegExp(pat.slice(3), 'i');
        return re.test(ctagLower) || re.test(cnLower);
      } catch { return false; }
    }
    const p = pat.toLowerCase();
    if (ctagLower === p) return true;
    if (ctagLower.startsWith(p + '_(') || ctagLower.startsWith(p + '_')) return true;
    return false;
  }

  function getCompiledWorkTaxonomy(wtag, poolIndices) {
    if (!wtag || !Array.isArray(poolIndices) || poolIndices.length === 0) return null;
    const def = getWorkTaxonomyDef(wtag);
    if (!def) return null;
    const cacheKey = `${wtag}|${poolIndices.length}|${indexVersion}`;
    if (taxonomyCompileCache.has(cacheKey)) {
      const hit = taxonomyCompileCache.get(cacheKey);
      taxonomyCompileCache.delete(cacheKey);
      taxonomyCompileCache.set(cacheKey, hit);
      return hit;
    }
    const facetsOut = [];
    if (Array.isArray(def.facets)) {
      for (let fi = 0; fi < def.facets.length; fi++) {
        const f = def.facets[fi];
        if (!f || !f.groups || typeof f.groups !== 'object') continue;
        const groupsOut = [];
        for (const [gName, pats] of Object.entries(f.groups)) {
          if (!Array.isArray(pats) || pats.length === 0) continue;
          const set = new Set();
          for (let k = 0; k < poolIndices.length; k++) {
            const idx = poolIndices[k];
            const ct = String(recordIds[idx] || '').split('::')[0];
            const cn = String((records[idx] && records[idx][0]) || '').toLowerCase();
            for (let p = 0; p < pats.length; p++) {
              if (matchTaxonomyPattern(pats[p], ct, cn)) { set.add(idx); break; }
            }
          }
          if (set.size > 0) groupsOut.push({ name: gName, set, count: set.size });
        }
        if (groupsOut.length > 0) facetsOut.push({ id: f.id || `f${fi}`, name: f.name || '分组', groups: groupsOut });
      }
    }
    const personaIdxToKey = new Map();
    const personaKeyToLabel = new Map();
    if (Array.isArray(def.personas)) {
      for (let pi = 0; pi < def.personas.length; pi++) {
        const pDef = def.personas[pi];
        if (!pDef || !pDef.name || !Array.isArray(pDef.match)) continue;
        const pKey = `p:${wtag}:${pi}`;
        for (let k = 0; k < poolIndices.length; k++) {
          const idx = poolIndices[k];
          if (personaIdxToKey.has(idx)) continue;
          const ct = String(recordIds[idx] || '').split('::')[0];
          const cn = String((records[idx] && records[idx][0]) || '').toLowerCase();
          for (let m = 0; m < pDef.match.length; m++) {
            if (matchTaxonomyPattern(pDef.match[m], ct, cn)) {
              personaIdxToKey.set(idx, pKey);
              personaKeyToLabel.set(pKey, pDef.name);
              break;
            }
          }
        }
      }
    }
    const compiled = { facets: facetsOut, personaIdxToKey, personaKeyToLabel };
    if (taxonomyCompileCache.size >= 5) {
      const oldest = taxonomyCompileCache.keys().next().value;
      if (oldest !== undefined) taxonomyCompileCache.delete(oldest);
    }
    taxonomyCompileCache.set(cacheKey, compiled);
    return compiled;
  }

  function extractBaseCharNameForFold(name) {
    const clean = cleanDisplayCharName(name);
    const m = clean.match(/^([^（(\[〔【]+?)(?:\s*[（(\[〔【].*)$/);
    return (m && m[1] && m[1].trim().length >= 1) ? m[1].trim() : clean;
  }

  function foldCharIndices(idxs, wtag, compiledTax) {
    if (!Array.isArray(idxs) || idxs.length === 0) return [];
    const groups = [];
    const keyToGroup = new Map();
    const pIdxMap = compiledTax ? compiledTax.personaIdxToKey : null;
    const pLabelMap = compiledTax ? compiledTax.personaKeyToLabel : null;
    for (let i = 0; i < idxs.length; i++) {
      const idx = idxs[i];
      const rec = records[idx];
      if (!rec) continue;
      let gKey = '';
      let gLabel = '';
      if (pIdxMap && pIdxMap.has(idx)) {
        gKey = pIdxMap.get(idx);
        gLabel = pLabelMap.get(gKey) || cleanDisplayCharName(rec[0]);
      } else {
        const wt = wtag || recordWorkTag[idx] || '';
        const base = extractBaseCharNameForFold(rec[0]);
        gKey = `b:${wt}:${base.toLowerCase()}`;
        gLabel = base;
      }
      let grp = keyToGroup.get(gKey);
      if (!grp) {
        grp = { key: gKey, label: gLabel, indices: [] };
        keyToGroup.set(gKey, grp);
        groups.push(grp);
      }
      grp.indices.push(idx);
    }
    return groups;
  }

  function inferWorkRegion(wtag, sub, explicitRegion) {
    if (explicitRegion && typeof explicitRegion === 'string') return explicitRegion;
    if (sub === '欧美动画与影视' || RE_WEST_WORKS.test(wtag)) return 'west';
    if (RE_CN_WORKS.test(wtag)) return 'cn';
    if (RE_KR_WORKS.test(wtag)) return 'kr';
    if (sub === '原创 / 画师企划 / 其他') return 'other';
    return 'jp';
  }
  function getWorkEra(year) {
    const y = Number(year) || 0;
    if (y < 1900) return 'unknown';
    if (y >= 2020) return '2020s';
    if (y >= 2010) return '2010s';
    if (y >= 2000) return '2000s';
    if (y >= 1990) return '1990s';
    return 'pre1990';
  }
  const RE_TRAIT_GENDER = /角色性别[：:]\s*([^\s。，\n]+)/;
  // 仅允许颜色与 hair/eyes 之间隔 0-1 个短修饰词（如 silver-white hair / light blue eyes），避免跨词误标 red_ribbon_in_black_hair
  const HAIR_BITS = [
    [1 << 2, /(?:^|[^a-z])black(?:[\s_-](?:white|silver|grey|gray|blue|red|brown|purple|green|pink|orange|blonde|blond|gold|golden|tinted|colored|ish))?[\s_-]+hair\b/i],
    [1 << 3, /(?:^|[^a-z])(?:brown|chestnut|brunette|auburn)(?:[\s_-](?:black|blonde|blond|red|orange|grey|gray|white|gold|golden|ish))?[\s_-]+hair\b/i],
    [1 << 4, /(?:^|[^a-z])(?:blonde|blond|golden|yellow)(?:[\s_-](?:white|silver|pink|orange|brown|green|ish))?[\s_-]+hair\b/i],
    [1 << 5, /(?:^|[^a-z])(?:white|silver|grey|gray)(?:[\s_-](?:white|silver|grey|gray|blue|purple|pink|blonde|blond|black|ish))?[\s_-]+hair\b/i],
    [1 << 6, /(?:^|[^a-z])(?:blue|aqua|cyan|teal)(?:[\s_-](?:green|white|silver|grey|gray|purple|black|ish))?[\s_-]+hair\b/i],
    [1 << 7, /(?:^|[^a-z])(?:pink|magenta)(?:[\s_-](?:white|silver|blonde|blond|purple|red|orange|ish))?[\s_-]+hair\b/i],
    [1 << 8, /(?:^|[^a-z])(?:red|crimson|scarlet)(?:[\s_-](?:brown|orange|pink|black|purple|ish))?[\s_-]+hair\b/i],
    [1 << 9, /(?:^|[^a-z])(?:purple|violet|lavender)(?:[\s_-](?:blue|pink|white|silver|black|grey|gray|ish))?[\s_-]+hair\b/i],
    [1 << 10, /(?:^|[^a-z])(?:green|emerald)(?:[\s_-](?:blue|yellow|black|white|grey|gray|ish))?[\s_-]+hair\b/i],
    [1 << 11, /(?:^|[^a-z])(?:orange|ginger)(?:[\s_-](?:red|brown|yellow|blonde|blond|pink|ish))?[\s_-]+hair\b/i],
    [1 << 12, /(?:^|[^a-z])(?:multicolored|two-tone|gradient|split-color|rainbow)[\s_-]+hair\b/i],
  ];
  const EYE_BITS = [
    [1 << 14, /(?:^|[^a-z])(?:blue|aqua|cyan)(?:[\s_-](?:green|grey|gray|purple|ish))?[\s_-]+eyes\b/i],
    [1 << 15, /(?:^|[^a-z])brown(?:[\s_-](?:red|amber|gold|golden|ish))?[\s_-]+eyes\b/i],
    [1 << 16, /(?:^|[^a-z])(?:red|crimson)(?:[\s_-](?:orange|pink|purple|brown|ish))?[\s_-]+eyes\b/i],
    [1 << 17, /(?:^|[^a-z])(?:green|emerald)(?:[\s_-](?:blue|yellow|gold|golden|ish))?[\s_-]+eyes\b/i],
    [1 << 18, /(?:^|[^a-z])(?:purple|violet)(?:[\s_-](?:blue|pink|red|ish))?[\s_-]+eyes\b/i],
    [1 << 19, /(?:^|[^a-z])(?:yellow|amber|golden|gold)(?:[\s_-](?:orange|green|brown|ish))?[\s_-]+eyes\b/i],
    [1 << 20, /(?:^|[^a-z])black[\s_-]+eyes\b/i],
    [1 << 21, /(?:^|[^a-z])pink(?:[\s_-](?:red|purple|ish))?[\s_-]+eyes\b/i],
    [1 << 22, /(?:^|[^a-z])(?:grey|gray|white|silver)(?:[\s_-](?:blue|green|purple|ish))?[\s_-]+eyes\b/i],
    [1 << 23, /(?:^|[^a-z])orange(?:[\s_-](?:red|yellow|amber|ish))?[\s_-]+eyes\b/i],
    [1 << 24, /\bheterochromia\b/i],
  ];
  function extractCharTraits(content) {
    if (!content || typeof content !== 'string') return 0;
    let mask = 0;
    const mg = RE_TRAIT_GENDER.exec(content);
    if (mg) {
      const g = mg[1];
      const baseG = g.replace(/[（(][^）)]*[）)]/g, '');
      const hasF = baseG.includes('女');
      const hasM = baseG.includes('男');
      if (hasF && hasM) mask |= 3;
      else if (hasF) mask |= 1;
      else if (hasM) mask |= 2;
      else mask |= 3;
    }
    for (let i = 0; i < HAIR_BITS.length; i++) {
      if (HAIR_BITS[i][1].test(content)) mask |= HAIR_BITS[i][0];
    }
    for (let i = 0; i < EYE_BITS.length; i++) {
      if (EYE_BITS[i][1].test(content)) mask |= EYE_BITS[i][0];
    }
    return mask;
  }
  async function copyTextCompat(text, okMsg = '已复制到剪贴板') {
    const str = String(text || '');
    if (!str) return;
    try {
      if (topWin.navigator && topWin.navigator.clipboard && typeof topWin.navigator.clipboard.writeText === 'function') {
        await topWin.navigator.clipboard.writeText(str);
        showToast(`📋 ${okMsg}`);
        return;
      }
    } catch {}
    try {
      const ta = topDoc.createElement('textarea');
      ta.value = str;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      topDoc.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = topDoc.execCommand && topDoc.execCommand('copy');
      ta.remove();
      showToast(ok ? `📋 ${okMsg}` : '复制失败，请长按下方文本框手动复制', !ok);
    } catch {
      showToast('复制失败，请长按下方文本框手动复制', true);
    }
  }
  let recordTraits = new Int32Array(0);
  let traitsHydrated = false;
  let traitsHydratePromise = null;
  let traitsHydrateVer = -1;

  let worksViewMode = 'dir'; // 'dir' 作品广场 | 'chars' 钻取角色列表
  let selectedCat = 'all';  // 'all' | 'game' | 'acg' | 'other'
  let selectedSub = 'all';  // 'all' | 子风格名
  let selectedRegion = 'all'; // 'all' | 'jp' | 'cn' | 'west' | 'kr' | 'other'
  let selectedEra = 'all';    // 'all' | '2020s' | '2010s' | '2000s' | '1990s' | 'pre1990' | 'unknown'
  let selectedCharGender = 'all';
  let selectedCharHair = 0;
  let selectedCharEye = 0;
  let workSortMode = 'year_desc'; // 'year_desc' | 'year_asc' | 'count_desc'
  let workPage = 1;
  let charPage = 1;
  const WORK_PAGE_SIZE = 20;
  const CHAR_PAGE_SIZE = 20;
  let packWorkMeta = {};
  let basePackWorkTaxonomy = {};
  let packWorkTaxonomy = {};
  let selectedFacetIdx = 0;
  let selectedFacetGroup = 'all';
  let foldSkinsMode = true;
  const taxonomyCompileCache = new Map(); // LRU max 5 works
  const expandedPersonaKeys = new Set();    // wtag -> [cat, sub, year]
  let searchHaystack = [];  // 预计算小写检索串（避免搜索时 22 万次临时 toLowerCase 触发 WebView GC 停顿）
  let catCountsCache = { all: 0, game: 0, acg: 0, other: 0 };
  let workFilterCacheKey = '';
  let workFilterCacheList = [];
  let workDisplayCacheKey = '';
  let workDisplayCacheItems = [];
  let workSearchTimer = null;
  let charSearchTimer = null;
  let blkSearchTimer = null;
  let activeTab = 'status'; // 'status' | 'works' | 'settings'
  let lastMatched = [];
  let lastSyncSig = '';
  let lastDiag = {
    trigger: '尚未扫描',
    time: '',
    costMs: 0,
    msgCount: 0,
    floorIds: [],
    skippedGreeting: false,
    rawLen: 0,
    cleanLen: 0,
    preview: '',
    worldbookStatus: '尚未写入',
    chatu8Status: '尚未同步',
    skippedNoChange: false,
  };
  let debounceTimer = null;
  let toastTimer = null;
  let syncing = false;
  let pendingResync = false;
  let pendingForce = false;
  let scheduledForce = false;
  let pendingReason = '自动更新';
  let eventStops = [];

  // -------------------- 配置读写 --------------------
  function loadCfg() {
    try {
      const raw = topWin.localStorage.getItem(CFG_KEY);
      if (!raw) return { ...DEFAULT_CFG };
      const parsed = JSON.parse(raw);
      // 兼容旧版 showFloatBtn 字段
      let floatMode = parsed.floatMode;
      if (!floatMode) {
        floatMode = parsed.showFloatBtn === false ? 'hidden' : 'edge';
      }
      return {
        ...DEFAULT_CFG,
        ...parsed,
        floatMode: ['edge', 'pill', 'hidden'].includes(floatMode) ? floatMode : 'edge',
        floatTopPct: clampInt(parsed.floatTopPct, 12, 88, DEFAULT_CFG.floatTopPct),
        theme: parsed.theme === 'dark' ? 'dark' : 'light',
        fontScale: parsed.fontScale === 'auto' ? 'auto' : ([0.9, 1, 1.12, 1.25].includes(Number(parsed.fontScale)) ? Number(parsed.fontScale) : 'auto'),
        scanRole: parsed.scanRole === 'all' ? 'all' : 'assistant',
        scanDepth: clampInt(parsed.scanDepth, 1, 5, DEFAULT_CFG.scanDepth),
        maxEntries: clampInt(parsed.maxEntries, 5, 30, DEFAULT_CFG.maxEntries),
        maxOutfits: clampInt(parsed.maxOutfits, 1, 15, DEFAULT_CFG.maxOutfits),
        skin: (typeof parsed.skin === 'string' && parsed.skin) ? parsed.skin : DEFAULT_CFG.skin,
        skipGreeting: parsed.skipGreeting !== false,
        enableOutfits: parsed.enableOutfits !== false,
        outfitAutoTrigger: parsed.outfitAutoTrigger === true,
        pinnedOutfitIds: Array.isArray(parsed.pinnedOutfitIds) ? parsed.pinnedOutfitIds.filter((x) => typeof x === 'string' && x) : [],
        diyOverrides: (parsed.diyOverrides && typeof parsed.diyOverrides === 'object' && !Array.isArray(parsed.diyOverrides)) ? parsed.diyOverrides : {},
        diyCustomChars: Array.isArray(parsed.diyCustomChars) ? parsed.diyCustomChars.filter((x) => x && typeof x.name === 'string' && x.name.trim()) : [],
        scopeWorks: Array.isArray(parsed.scopeWorks) ? parsed.scopeWorks.filter(Boolean) : [],
        cfgVersion: CFG_VERSION,
        pinnedIds: Array.isArray(parsed.pinnedIds)
          ? Array.from(new Set(parsed.pinnedIds.filter((x) => typeof x === 'string' && x)))
          : [],
        blockedIds: Array.isArray(parsed.blockedIds)
          ? Array.from(new Set(parsed.blockedIds.filter((x) => typeof x === 'string' && x)))
          : [],
        manifestUrl: typeof parsed.manifestUrl === 'string' && parsed.manifestUrl.trim()
          ? parsed.manifestUrl.trim()
          : DEFAULT_MANIFEST_URL,
        legacyPinnedIndices: (!Array.isArray(parsed.pinnedIds) && Array.isArray(parsed.pinnedIndices))
          ? parsed.pinnedIndices.filter((x) => Number.isInteger(x) && x >= 0)
          : [],
      };
    } catch {
      return { ...DEFAULT_CFG };
    }
  }

  function saveCfg() {
    try {
      topWin.localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
      return true;
    } catch (err) {
      if (err && err.name === 'SecurityError') return true;
      return false;
    }
  }

  function clampInt(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  // -------------------- 酒馆多格式文本清洗 --------------------
  function cleanTavernText(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let s = raw;
    s = s.replace(/<(think|thinking|thought|reasoning|cot|scratchpad)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    s = s.replace(/<\/?(think|thinking|thought|reasoning|cot|scratchpad)\b[^>]*>/gi, ' ');
    s = s.replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    s = s.replace(/<!--[\s\S]*?-->/g, ' ');
    s = s.replace(/<(images|image|UpdateVariable|variable_update|memory|status_block)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    s = s.replace(/```[\s\S]*?```/g, ' ');
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
    s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '');
    s = s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&');
    s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
    s = s.replace(/(\*\*|__|~~|`)/g, '');
    s = s.replace(/\*([^\n*]{1,24})\*/g, '$1');
    s = s.replace(/[ \t\r]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    return s;
  }

  // -------------------- IndexedDB 存储 --------------------
  function getIDB() {
    return topWin.indexedDB || window.indexedDB;
  }

  function openDB() {
    return new Promise((resolve, reject) => {
      const idb = getIDB();
      if (!idb) return reject(new Error('当前环境不支持 IndexedDB'));
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(DB_STORE)) {
          db.createObjectStore(DB_STORE);
        }
        if (!db.objectStoreNames.contains(DB_CHUNK_STORE)) {
          db.createObjectStore(DB_CHUNK_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('打开 IndexedDB 失败'));
    });
  }

  function cachePutContent(idx, text) {
    if (contentCache.size >= 300) {
      const firstKey = contentCache.keys().next().value;
      if (firstKey !== undefined) contentCache.delete(firstKey);
    }
    contentCache.set(idx, text);
  }

  async function fetchCharContentsByIndices(idxs) {
    const result = new Map();
    if (!Array.isArray(idxs) || idxs.length === 0) return result;
    const missingByChunk = new Map();
    for (let i = 0; i < idxs.length; i++) {
      const idx = idxs[i];
      if (idx < 0 || idx >= records.length) continue;
      const recCid = recordIds[idx];
      const diyOv = recCid && cfg.diyOverrides && cfg.diyOverrides[recCid];
      if (diyOv && typeof diyOv.content === 'string' && diyOv.content.trim()) {
        cachePutContent(idx, diyOv.content);
        result.set(idx, diyOv.content);
        continue;
      }
      if (contentCache.has(idx)) {
        result.set(idx, contentCache.get(idx));
        continue;
      }
      const inMem = records[idx] && records[idx][3];
      if (typeof inMem === 'string' && inMem.length > 0) {
        cachePutContent(idx, inMem);
        result.set(idx, inMem);
        continue;
      }
      const cid = Math.floor(idx / CHUNK_SIZE);
      let arr = missingByChunk.get(cid);
      if (!arr) { arr = []; missingByChunk.set(cid, arr); }
      arr.push(idx);
    }
    if (missingByChunk.size === 0) return result;
    try {
      const db = await openDB();
      if (!db.objectStoreNames.contains(DB_CHUNK_STORE)) { db.close(); return result; }
      await new Promise((resolve) => {
        const tx = db.transaction(DB_CHUNK_STORE, 'readonly');
        const store = tx.objectStore(DB_CHUNK_STORE);
        let left = missingByChunk.size;
        const doneOne = () => { if (--left <= 0) { db.close(); resolve(); } };
        for (const [cid, list] of missingByChunk.entries()) {
          const req = store.get(`chunk_${cid}`);
          req.onsuccess = () => {
            try {
              const raw = req.result;
              const arr = typeof raw === 'string' ? JSON.parse(raw) : (Array.isArray(raw) ? raw : []);
              const base = cid * CHUNK_SIZE;
              for (let k = 0; k < list.length; k++) {
                const idx = list[k];
                const txt = String(arr[idx - base] || '');
                cachePutContent(idx, txt);
                result.set(idx, txt);
              }
            } catch {}
            doneOne();
          };
          req.onerror = () => doneOne();
        }
      });
    } catch {}
    return result;
  }

  async function hydrateFullRecordsForExport(strict = true, excludeDiy = true) {
    // 当 excludeDiy=true（用于备份、增量合并、云端补丁、一键去重）时，仅读取纯净底库（不含 DIY 覆盖与自建角色），防止 DIY 被永久写进底库或重复叠加
    const srcList = (excludeDiy && lastLoadedPackRef && Array.isArray(lastLoadedPackRef.records))
      ? lastLoadedPackRef.records
      : records;
    const n = srcList.length;
    const out = new Array(n);
    const needChunks = new Set();
    for (let i = 0; i < n; i++) {
      const r = srcList[i];
      if (typeof r[3] === 'string' && r[3].length > 0) {
        out[i] = [r[0], r[1], r[2], r[3], r[4] || 0, r[5] || 0];
      } else if (!excludeDiy && contentCache.has(i) && contentCache.get(i)) {
        out[i] = [r[0], r[1], r[2], contentCache.get(i), r[4] || 0, r[5] || 0];
      } else {
        needChunks.add(Math.floor(i / CHUNK_SIZE));
      }
    }
    if (needChunks.size > 0) {
      const db = await openDB();
      if (!db.objectStoreNames.contains(DB_CHUNK_STORE)) {
        db.close();
        if (strict && isHotSplitMode) throw new Error('本地正文分片表缺失，已中止以防写入空正文');
      } else {
        await new Promise((resolve, reject) => {
          let failed = false;
          const fail = (err) => {
            if (failed) return;
            failed = true;
            try { db.close(); } catch {}
            reject(err instanceof Error ? err : new Error(String(err || '读取正文分片失败')));
          };
          const tx = db.transaction(DB_CHUNK_STORE, 'readonly');
          const store = tx.objectStore(DB_CHUNK_STORE);
          let left = needChunks.size;
          const doneOne = () => { if (!failed && --left <= 0) { db.close(); resolve(); } };
          tx.onerror = () => { if (strict) fail(tx.error || new Error('正文分片事务失败')); else doneOne(); };
          for (const cid of needChunks) {
            const req = store.get(`chunk_${cid}`);
            req.onsuccess = () => {
              if (failed) return;
              try {
                const raw = req.result;
                if (raw === undefined || raw === null) {
                  if (strict && isHotSplitMode) return fail(new Error(`缺失本地正文分片 chunk_${cid}`));
                }
                const arr = typeof raw === 'string' ? JSON.parse(raw) : (Array.isArray(raw) ? raw : null);
                const base = cid * CHUNK_SIZE;
                const limit = Math.min(n, base + CHUNK_SIZE);
                const expectedLen = limit - base;
                if (!Array.isArray(arr) || (strict && isHotSplitMode && arr.length < expectedLen)) {
                  if (strict && isHotSplitMode) return fail(new Error(`正文分片 chunk_${cid} 损坏或截短 (${Array.isArray(arr) ? arr.length : 0}/${expectedLen})`));
                } else {
                  for (let i = base; i < limit; i++) {
                    const cell = arr[i - base];
                    if (strict && isHotSplitMode && (typeof cell !== 'string' || !cell.trim())) {
                      return fail(new Error(`正文分片 chunk_${cid} 第 ${i - base} 条正文为空或损坏`));
                    }
                    if (!out[i]) {
                      const r = srcList[i];
                      out[i] = [r[0], r[1], r[2], String(cell || ''), r[4] || 0, r[5] || 0];
                    }
                  }
                }
              } catch (err) {
                if (strict) return fail(err);
              }
              doneOne();
            };
            req.onerror = () => {
              if (strict) fail(req.error || new Error(`读取正文分片 chunk_${cid} 失败`));
              else doneOne();
            };
          }
        });
      }
    }
    for (let i = 0; i < n; i++) {
      if (!out[i]) {
        const r = srcList[i];
        out[i] = [r[0], r[1], r[2], String(r[3] || ''), r[4] || 0, r[5] || 0];
      }
    }
    return out;
  }

  async function savePackToDB(pack) {
    if (isDestroyed) throw new Error('实例已销毁，已中止写入');
    const myWriteEpoch = ++dbWriteEpoch;
    if (legacyMigrateTimer) { clearTimeout(legacyMigrateTimer); legacyMigrateTimer = null; }
    const db = await openDB();
    if (isDestroyed || myWriteEpoch !== dbWriteEpoch) {
      try { db.close(); } catch {}
      throw new Error('数据库写入已过期或实例已销毁，已中止覆盖');
    }
    const obj = typeof pack === 'string' ? JSON.parse(pack) : pack;
    const rawRecs = Array.isArray(obj && obj.records) ? obj.records : [];
    const vols = Array.isArray(obj && obj.volumes) ? obj.volumes : [];
    const hasChunksStore = db.objectStoreNames.contains(DB_CHUNK_STORE);
    const hasContentInRecs = rawRecs.some((r) => typeof r[3] === 'string' && r[3].length > 0);

    if (!hasChunksStore || !hasContentInRecs) {
      const payload = JSON.stringify(obj);
      return new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(payload, obj && obj.hotSplit ? DB_HOT_KEY : DB_KEY);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error || new Error('写入 IndexedDB 失败')); };
      });
    }

    // 冷热分离写入：10万条5行正文按500人/块沉底存 content_chunks；内存与 hot_pack 只留轻量索引
    const n = rawRecs.length;
    const hotRecords = new Array(n);
    const chunks = [];
    for (let base = 0; base < n; base += CHUNK_SIZE) {
      const end = Math.min(n, base + CHUNK_SIZE);
      const slice = new Array(end - base);
      for (let i = base; i < end; i++) {
        const r = rawRecs[i];
        const content = String(r[3] || '');
        slice[i - base] = content;
        const ctag = (typeof r[6] === 'string' && r[6]) ? r[6] : extractCtag(content);
        const wtag = (typeof r[7] === 'string' && r[7]) ? r[7] : extractWorkTag(content, vols[r[5] || 0] || '');
        const traits = (typeof r[9] === 'number' && r[9] > 0) ? r[9] : extractCharTraits(content);
        hotRecords[i] = [r[0], r[1], r[2], '', r[4] || 0, r[5] || 0, ctag, wtag, r[8] || '', traits];
      }
      chunks.push([`chunk_${Math.floor(base / CHUNK_SIZE)}`, JSON.stringify(slice)]);
    }
    const hotPack = { ...obj, records: hotRecords, hotSplit: true };
    const hotPayload = JSON.stringify(hotPack);

    return new Promise((resolve, reject) => {
      const tx = db.transaction([DB_STORE, DB_CHUNK_STORE], 'readwrite');
      const pStore = tx.objectStore(DB_STORE);
      const cStore = tx.objectStore(DB_CHUNK_STORE);
      cStore.clear();
      for (let c = 0; c < chunks.length; c++) {
        cStore.put(chunks[c][1], chunks[c][0]);
      }
      pStore.put(hotPayload, DB_HOT_KEY);
      try { pStore.delete(DB_KEY); } catch {}
      tx.oncomplete = () => {
        db.close();
        contentCache.clear();
        isHotSplitMode = true;
        if (Array.isArray(obj.records)) {
          obj.records = hotRecords;
          obj.hotSplit = true;
        }
        resolve();
      };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('写入冷热分片 IndexedDB 失败')); };
    });
  }

  async function loadPackFromDB() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const store = tx.objectStore(DB_STORE);
      const hotReq = store.get(DB_HOT_KEY);
      hotReq.onsuccess = () => {
        if (hotReq.result) {
          db.close();
          isHotSplitMode = true;
          const rawHot = hotReq.result;
          try {
            return resolve(typeof rawHot === 'string' ? JSON.parse(rawHot) : rawHot);
          } catch (e) {
            return reject(e);
          }
        }
        const legacyReq = store.get(DB_KEY);
        legacyReq.onsuccess = () => {
          db.close();
          const raw = legacyReq.result;
          if (!raw) return resolve(null);
          let parsed = raw;
          if (typeof raw === 'string') {
            try { parsed = JSON.parse(raw); } catch (e) { return reject(e); }
          }
          isHotSplitMode = false;
          try {
            const migEpoch = dbWriteEpoch;
            if (legacyMigrateTimer) { clearTimeout(legacyMigrateTimer); legacyMigrateTimer = null; }
            legacyMigrateTimer = setTimeout(() => {
              legacyMigrateTimer = null;
              if (isDestroyed || migEpoch !== dbWriteEpoch) return; // 实例已销毁或已有新库写入，严禁旧库回写覆盖
              savePackToDB(parsed).then(() => {
                if (isDestroyed || lastLoadedPackRef !== parsed) return;
                if (parsed && Array.isArray(parsed.records) && parsed.records.length === baseRecordCount) {
                  for (let i = 0; i < baseRecordCount; i++) {
                    const cid = recordIds[i];
                    const ov = cid && cfg.diyOverrides && cfg.diyOverrides[cid];
                    if (ov && typeof ov.content === 'string' && ov.content.trim()) {
                      cachePutContent(i, ov.content);
                      continue;
                    }
                    if (records[i] && typeof records[i][3] === 'string' && records[i][3].length > 0) {
                      const ctag = records[i][6] || extractCtag(records[i][3]);
                      const wtag = records[i][7] || recordWorkTag[i] || '';
                      records[i] = [records[i][0], records[i][1], records[i][2], '', records[i][4] || 0, records[i][5] || 0, ctag, wtag, records[i][8] || ''];
                    }
                  }
                  isHotSplitMode = true;
                }
              }).catch(() => {});
            }, 1200);
          } catch {}
          resolve(parsed);
        };
        legacyReq.onerror = () => { db.close(); reject(legacyReq.error || new Error('读取 IndexedDB 失败')); };
      };
      hotReq.onerror = () => { db.close(); reject(hotReq.error || new Error('读取热索引失败')); };
    });
  }

  async function saveBackupToDB(pack) {
    if (!pack || !Array.isArray(pack.records) || pack.records.length === 0) return;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).put(typeof pack === 'string' ? pack : JSON.stringify(pack), DB_BACKUP_KEY);
      tx.oncomplete = () => { db.close(); hasBackup = true; resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('写入快照失败')); };
    });
  }

  async function loadBackupFromDB() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).get(DB_BACKUP_KEY);
      req.onsuccess = () => { db.close(); const r = req.result; if (!r) return resolve(null); if (typeof r === 'string') { try { return resolve(JSON.parse(r)); } catch { return resolve(null); } } resolve(r); };
      req.onerror = () => { db.close(); reject(req.error || new Error('读取快照失败')); };
    });
  }

  async function hasBackupInDB() {
    try {
      const db = await openDB();
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction(DB_STORE, 'readonly');
          const store = tx.objectStore(DB_STORE);
          const req = typeof store.count === 'function' ? store.count(DB_BACKUP_KEY) : store.getKey(DB_BACKUP_KEY);
          req.onsuccess = () => { db.close(); resolve(Boolean(req.result)); };
          req.onerror = () => { db.close(); resolve(false); };
        } catch {
          try { db.close(); } catch {}
          resolve(false);
        }
      });
    } catch {
      return false;
    }
  }

  async function clearPackFromDB() {
    dbWriteEpoch++;
    if (legacyMigrateTimer) { clearTimeout(legacyMigrateTimer); legacyMigrateTimer = null; }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const hasChunks = db.objectStoreNames.contains(DB_CHUNK_STORE);
      const tx = db.transaction(hasChunks ? [DB_STORE, DB_CHUNK_STORE] : DB_STORE, 'readwrite');
      const store = tx.objectStore(DB_STORE);
      store.delete(DB_KEY);
      store.delete(DB_HOT_KEY);
      store.delete(DB_BACKUP_KEY);
      if (hasChunks) tx.objectStore(DB_CHUNK_STORE).clear();
      tx.oncomplete = () => { db.close(); contentCache.clear(); isHotSplitMode = false; hasBackup = false; resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('清空 IndexedDB 失败')); };
    });
  }

  async function deleteMainPackFromDB() {
    dbWriteEpoch++;
    if (legacyMigrateTimer) { clearTimeout(legacyMigrateTimer); legacyMigrateTimer = null; }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).delete(DB_KEY);
      tx.objectStore(DB_STORE).delete(DB_HOT_KEY);
      contentCache.clear();
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('清空旧主库失败')); };
    });
  }

  function pruneStaleUserCfgIds() {
    let pruned = 0;
    const validWtags = new Set((workCatalog || []).map((w) => w.wtag));
    if (Array.isArray(cfg.pinnedIds) && cfg.pinnedIds.length > 0) {
      const next = cfg.pinnedIds.filter((id) => idToIdx.has(id));
      pruned += cfg.pinnedIds.length - next.length;
      cfg.pinnedIds = next;
    }
    if (Array.isArray(cfg.blockedIds) && cfg.blockedIds.length > 0) {
      const next = cfg.blockedIds.filter((id) => idToIdx.has(id));
      pruned += cfg.blockedIds.length - next.length;
      cfg.blockedIds = next;
    }
    if (Array.isArray(cfg.scopeWorks) && cfg.scopeWorks.length > 0) {
      const next = cfg.scopeWorks.filter((wt) => validWtags.has(wt));
      pruned += cfg.scopeWorks.length - next.length;
      cfg.scopeWorks = next;
    }
    if (Array.isArray(cfg.pinnedOutfitIds) && cfg.pinnedOutfitIds.length > 0 && outfits.length > 0) {
      const nextO = cfg.pinnedOutfitIds.filter((id) => outfitIdToIdx.has(id));
      pruned += cfg.pinnedOutfitIds.length - nextO.length;
      cfg.pinnedOutfitIds = nextO;
    }
    if (pruned > 0) saveCfg();
    return pruned;
  }

  // -------------------- 索引 + 5,972 部作品精准分类构建 --------------------
  const RE_WORK = /作品名是([^。\n，]+)/;
  const RE_CTAG = /角色的tag是([^，,\n。]+)/;

  function extractWorkTag(content, fallbackVolName) {
    if (typeof content === 'string') {
      const p = content.indexOf('作品名是');
      if (p !== -1) {
        let end = p + 4;
        const n = content.length;
        while (end < n) {
          const ch = content.charCodeAt(end);
          if (ch === 12290 || ch === 10 || ch === 65292) break;
          end++;
        }
        const val = content.slice(p + 4, end).trim();
        if (val) return val;
      }
    }
    return fallbackVolName || '未分类作品';
  }

  const RE_OTAG = /服装的tag是([^，,\n。]+)/;
  function computeOutfitId(rec) {
    const content = String((rec && rec[3]) || '');
    const m = content.match(RE_OTAG);
    const otag = m && m[1] ? m[1].trim().toLowerCase() : '';
    const name = String((rec && rec[0]) || '').trim().toLowerCase().replace(/\s+/g, '');
    if (otag) return `${otag}::${name}`;
    const wtag = String((rec && rec[5]) || '').trim().toLowerCase();
    return `${wtag}::${name}`;
  }

  function buildOutfitIndex(rawOutfits) {
    outfits = Array.isArray(rawOutfits) ? rawOutfits : [];
    outfitIds = new Array(outfits.length);
    outfitIdToIdx = new Map();
    outfitHaystack = new Array(outfits.length);
    for (let i = 0; i < outfits.length; i++) {
      const o = outfits[i];
      const oid = computeOutfitId(o);
      outfitIds[i] = oid;
      outfitIdToIdx.set(oid, i);
      const name = String(o[0] || '');
      const keys = Array.isArray(o[1]) ? o[1].join(' ') : '';
      const sec = Array.isArray(o[2]) ? o[2].join(' ') : '';
      const content = String(o[3] || '');
      const wtag = String(o[5] || '');
      const cat = String(o[6] || '');
      const workCn = String(o[7] || '');
      outfitHaystack[i] = `${name} ${keys} ${sec} ${wtag} ${cat} ${workCn} ${content}`.toLowerCase();
    }
  }

  function scanTextForOutfits(text) {
    if (!text || outfits.length === 0) return [];
    const textLower = text.toLowerCase();
    const hits = [];
    for (let i = 0; i < outfits.length; i++) {
      const o = outfits[i];
      const keys = Array.isArray(o[1]) ? o[1] : [];
      const sec = Array.isArray(o[2]) ? o[2] : [];
      const flags = o[4] || 0;
      const cs = Boolean(flags & 1);
      const ww = Boolean(flags & 2);
      const matchedKeys = [];
      for (const k of keys) {
        if (k && matchSingleKey(k, text, textLower, cs, ww)) {
          matchedKeys.push(k);
        }
      }
      if (matchedKeys.length === 0) continue;
      if (sec.length > 0) {
        let secOk = false;
        for (const s of sec) {
          if (s && matchSingleKey(s, text, textLower, false, false)) {
            secOk = true;
            break;
          }
        }
        if (!secOk) continue;
      }
      hits.push({
        idx: i,
        oid: outfitIds[i],
        name: o[0],
        matchedKeys,
        wtag: o[5] || '',
        cat: o[6] || '专属服饰',
        workCn: o[7] || o[5] || '',
        pinned: false,
      });
    }
    return hits;
  }


  function extractCtag(content) {
    if (typeof content !== 'string') return '';
    const p = content.indexOf('角色的tag是');
    if (p === -1) return '';
    let end = p + 7;
    const n = content.length;
    while (end < n) {
      const ch = content.charCodeAt(end);
      if (ch === 65292 || ch === 44 || ch === 10 || ch === 12290) break;
      end++;
    }
    return content.slice(p + 7, end).trim().toLowerCase();
  }

  function normName(s) {
    if (!s) return '';
    const str = String(s);
    const len = str.length;
    let out = '';
    for (let i = 0; i < len; i++) {
      const c = str.charCodeAt(i);
      if (c <= 32 || c === 95 || c === 45 || c === 183 || c === 8226 || c === 12539 || c === 12288) continue;
      if (c === 65288) out += '(';
      else if (c === 65289) out += ')';
      else if (c >= 65 && c <= 90) out += String.fromCharCode(c + 32);
      else out += str[i];
    }
    return out;
  }

  function countCjkChars(str) {
    let c = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code >= 0x4e00 && code <= 0x9fff) c++;
    }
    return c;
  }

  function ensureSearchHaystack() {
    if (searchHaystackBuilt) return;
    const __hsT0 = performance.now();
    const n = records.length;
    searchHaystack = new Array(n);
    for (let i = 0; i < n; i++) {
      const rec = records[i];
      const keys = rec[1];
      searchHaystack[i] = `${rec[0] || ''}\x01${Array.isArray(keys) ? keys.join('\x01') : ''}`.toLowerCase();
    }
    searchHaystackBuilt = true;
    perfStats.haystackMs = Number((performance.now() - __hsT0).toFixed(1));
  }

  // 全局稳定主键：ctag::normName（皮肤与本体永不误撞，同名同tag跨卷自动识别为同一人）
  function computeCanonicalId(rec) {
    if (rec && typeof rec[8] === 'string' && rec[8]) return rec[8];
    const name = normName(rec[0]);
    const ctag = (typeof rec[6] === 'string' && rec[6]) ? rec[6] : extractCtag(rec[3]);
    if (ctag) return `${ctag}::${name}`;
    const wtag = ((typeof rec[7] === 'string' && rec[7]) ? rec[7] : extractWorkTag(rec[3], '')).toLowerCase();
    const k0 = Array.isArray(rec[1]) && rec[1][0] ? String(rec[1][0]).trim().toLowerCase() : '';
    return `${wtag}::${name}::${k0}`;
  }

  function recordRichness(rec) {
    return ((rec[1] && rec[1].length) || 0) * 10 + ((rec[2] && rec[2].length) || 0) * 5 + ((rec[3] && rec[3].length) || 0);
  }

  function healthAuditRecords(recList) {
    const seen = new Set();
    let dupCount = 0;
    let missingWork = 0;
    let emptyKeys = 0;
    let oneCharNaked = 0;
    for (let i = 0; i < recList.length; i++) {
      const r = recList[i];
      const cid = computeCanonicalId(r);
      if (seen.has(cid)) dupCount++;
      else seen.add(cid);
      if (!(typeof r[7] === 'string' && r[7].trim()) && !RE_WORK.test(r[3] || '')) missingWork++;
      const ks = Array.isArray(r[1]) ? r[1] : [];
      const sec = Array.isArray(r[2]) ? r[2] : [];
      if (ks.length === 0) emptyKeys++;
      if (sec.length === 0 && ks.some((k) => String(k).trim().length === 1)) oneCharNaked++;
    }
    return { total: recList.length, unique: seen.size, dupCount, missingWork, emptyKeys, oneCharNaked };
  }

  let basePackWorkMeta = {};
  function buildIndex(pack, skipDiy = false) {
    const __biT0 = performance.now();
    // 递增索引版本号并先作废旧 Worker，杜绝索引切换期间挂起请求返回旧索引命中
    indexVersion++;
    terminateScanWorker();
    lastLoadedPackRef = pack;
    packMeta = {
      version: pack.version || 'unknown',
      count: Array.isArray(pack.records) ? pack.records.length : 0,
      volumes: Array.isArray(pack.volumes) ? pack.volumes : [],
    };
    basePackWorkMeta = (pack.workMeta && typeof pack.workMeta === 'object') ? { ...pack.workMeta } : {};
    packWorkMeta = { ...basePackWorkMeta };
    basePackWorkTaxonomy = (pack.workTaxonomy && typeof pack.workTaxonomy === 'object') ? { ...pack.workTaxonomy } : {};
    packWorkTaxonomy = { ...basePackWorkTaxonomy };
    taxonomyCompileCache.clear();
    expandedPersonaKeys.clear();
    const baseRecs = Array.isArray(pack.records) ? pack.records : [];
    baseRecordCount = baseRecs.length;
    const hasDiyOvr = !skipDiy && cfg.diyOverrides && Object.keys(cfg.diyOverrides).length > 0;
    const hasDiyCust = !skipDiy && Array.isArray(cfg.diyCustomChars) && cfg.diyCustomChars.length > 0;
    if (hasDiyOvr || hasDiyCust) {
      records = baseRecs.slice();
      if (hasDiyOvr) {
        for (let i = 0; i < records.length; i++) {
          const r = records[i];
          const origCid = computeCanonicalId(r);
          const ov = cfg.diyOverrides[origCid];
          if (ov) {
            const ctag = (typeof r[6] === 'string' && r[6]) ? r[6] : extractCtag(r[3]);
            const wtag = (typeof r[7] === 'string' && r[7]) ? r[7] : extractWorkTag(r[3], packMeta.volumes[r[5] || 0] || '');
            const ovHasContent = typeof ov.content === 'string' && ov.content.trim().length > 0;
            const ovTraits = ovHasContent ? extractCharTraits(ov.content) : (typeof r[9] === 'number' ? r[9] : 0);
            records[i] = [
              ov.name || r[0],
              Array.isArray(ov.keys) && ov.keys.length > 0 ? ov.keys : r[1],
              Array.isArray(ov.sec) ? ov.sec : r[2],
              ovHasContent ? ov.content : r[3],
              r[4] || 0,
              r[5] || 0,
              ctag,
              wtag,
              origCid, // 锁定原稳定主键：DIY 改名后固定/屏蔽/恢复原版全部永不失效
              ovTraits,
            ];
            if (typeof ov.content === 'string' && ov.content.trim()) cachePutContent(i, ov.content);
          }
        }
      }
      if (hasDiyCust) {
        if (!packWorkMeta['diy_custom']) packWorkMeta['diy_custom'] = ['other', '我的 DIY 自建', 2026, '我的 DIY 自建'];
        for (let c = 0; c < cfg.diyCustomChars.length; c++) {
          const dc = cfg.diyCustomChars[c];
          const wt = (dc.wtag || 'diy_custom').trim() || 'diy_custom';
          if (wt !== 'diy_custom' && dc.workCn && !packWorkMeta[wt]) {
            packWorkMeta[wt] = ['other', '我的 DIY 自建', 2026, dc.workCn];
          }
          const idxNew = records.length;
          const origDiyCid = dc.cid || `diy_${c}::${normName(dc.name)}`;
          const ctagDiy = String(origDiyCid).split('::')[0];
          records.push([
            dc.name,
            Array.isArray(dc.keys) && dc.keys.length > 0 ? dc.keys : [dc.name],
            Array.isArray(dc.sec) ? dc.sec : [],
            String(dc.content || ''),
            0,
            0,
            ctagDiy,
            wt,
            origDiyCid, // 锁定自建角色主键，改名后仍精准对应同一条 DIY 记录
          ]);
          if (dc.content) cachePutContent(idxNew, String(dc.content));
        }
      }
    } else {
      records = baseRecs;
    }
    bigramMap = new Map();
    shortList = [];
    recordWorkTag = new Array(records.length);
    recordIds = new Array(records.length);
    recordTraits = new Int32Array(records.length);
    let __traitsMissingCnt = 0;
    searchHaystack = [];
    searchHaystackBuilt = false;
    scanStamp = new Uint32Array(records.length);
    scanEpoch = 0;
    idToIdx = new Map();
    workFilterCacheKey = '';
    workDisplayCacheKey = '';
    if (selectedWorkTag && !workByTag.has(selectedWorkTag)) {
      selectedWorkTag = '';
      selectedFacetIdx = 0;
      selectedFacetGroup = 'all';
      worksViewMode = 'dir';
      charPage = 1;
    }
    workDisplayCacheItems = [];
    workFilterCacheList = [];
    buildOutfitIndex(pack && Array.isArray(pack.outfits) ? pack.outfits : []);

    const workBuckets = new Map(); // wtag -> { wtag, indices: [], cnFreq: Map<string, number>, volNames: Set }

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const keys = rec[1];
      const sec = rec[2];
      const content = rec[3];
      const volName = packMeta.volumes[rec[5] || 0] || '';
      if (typeof rec[9] === 'number' && rec[9] > 0) {
        recordTraits[i] = rec[9];
      } else if (typeof content === 'string' && content.length > 0) {
        recordTraits[i] = extractCharTraits(content);
      } else {
        __traitsMissingCnt++;
      }

      // 0) 稳定主键与预计算小写检索串（消除搜索期 GC 抖动）
      const cid = computeCanonicalId(rec);
      recordIds[i] = cid;
      if (!idToIdx.has(cid)) idToIdx.set(cid, i);
      // searchHaystack 按需延迟构建，降低启动耗时与内存占用

      // 1) 作品归类
      const wtag = (typeof rec[7] === 'string' && rec[7]) ? rec[7] : extractWorkTag(content, volName);
      recordWorkTag[i] = wtag;
      let wb = workBuckets.get(wtag);
      if (!wb) {
        const wm = packWorkMeta[wtag];
        const hasStdCn = Array.isArray(wm) && typeof wm[3] === 'string' && wm[3].trim().length > 0;
        wb = { wtag, indices: [], cnFreq: new Map(), volNames: new Set(), needCnFreq: !hasStdCn };
        workBuckets.set(wtag, wb);
      }
      wb.indices.push(i);
      if (volName) wb.volNames.add(volName);
      if ((wb.needCnFreq || wb.cnFreq.size < 6) && Array.isArray(sec) && sec.length > 0) {
        // 次级关键词前 2 个通常是作品中文名与简称（过滤掉「指定作品」等占位词与外貌词）
        for (let s = 0; s < Math.min(2, sec.length); s++) {
          const sk = sec[s];
          if (
            typeof sk === 'string' &&
            sk.length >= 2 &&
            !/^(指定作品|原作|原著|未分类|未知作品|其他|通用|角色|动漫|游戏|特摄)$/.test(sk) &&
            !/[发瞳眼辫耳尾角翼裙服]/.test(sk)
          ) {
            wb.cnFreq.set(sk, (wb.cnFreq.get(sk) || 0) + 1);
          }
        }
      }

      // 2) 2-gram 主词索引（零 per-record Set 分配）
      if (!Array.isArray(keys)) continue;
      let addedShort = false;
      let bg0 = '', bg1 = '', bg2 = '', bg3 = '';
      let bgExtra = null;
      let bgCount = 0;
      for (let j = 0; j < keys.length; j++) {
        const k = keys[j];
        if (typeof k !== 'string' || !k) continue;
        const kl = k.toLowerCase();
        if (kl.length === 1) {
          if (!addedShort) {
            shortList.push(i);
            addedShort = true;
          }
        } else {
          const bg = kl.slice(0, 2);
          let dup = false;
          if (bgCount > 0 && bg === bg0) dup = true;
          else if (bgCount > 1 && bg === bg1) dup = true;
          else if (bgCount > 2 && bg === bg2) dup = true;
          else if (bgCount > 3 && bg === bg3) dup = true;
          else if (bgExtra && bgExtra.has(bg)) dup = true;
          if (!dup) {
            if (bgCount === 0) bg0 = bg;
            else if (bgCount === 1) bg1 = bg;
            else if (bgCount === 2) bg2 = bg;
            else if (bgCount === 3) bg3 = bg;
            else {
              if (!bgExtra) bgExtra = new Set();
              bgExtra.add(bg);
            }
            bgCount++;
            let arr = bigramMap.get(bg);
            if (!arr) {
              arr = [];
              bigramMap.set(bg, arr);
            }
            arr.push(i);
          }
        }
      }
    }

    const __biT1 = performance.now();
    // 构建「唯一全名直通表」：统计所有本体角色(无括号)的>=3汉字主词，仅全局唯一者免强求作品名sec
    uniqueBaseFullNames = new Set();
    const baseKeyFreq = new Map();
    for (let i = 0; i < records.length; i++) {
      const rName = String(records[i][0] || '');
      if (rName.indexOf('（') !== -1 || rName.indexOf('(') !== -1) continue;
      const rKeys = records[i][1];
      if (!Array.isArray(rKeys)) continue;
      for (let j = 0; j < rKeys.length; j++) {
        const rawK = rKeys[j];
        if (typeof rawK !== 'string' || rawK.length < 3) continue;
        if (countCjkChars(rawK) < 3) continue;
        const kl = rawK.trim().toLowerCase();
        if (!kl || GENERIC_FULLNAME_BLOCK.has(kl)) continue;
        baseKeyFreq.set(kl, (baseKeyFreq.get(kl) || 0) + 1);
      }
    }
    for (const [kl, cnt] of baseKeyFreq.entries()) {
      if (cnt === 1) uniqueBaseFullNames.add(kl);
    }

    const __biT2 = performance.now();
    // 生成按人数降序排列的作品目录
    workCatalog = [];
    workByTag = new Map();
    for (const wb of workBuckets.values()) {
      let bestCn = '';
      let bestCnt = 0;
      const aliases = [];
      for (const [k, cnt] of wb.cnFreq.entries()) {
        aliases.push(k);
        if (cnt > bestCnt || (cnt === bestCnt && k.length > bestCn.length)) {
          bestCn = k;
          bestCnt = cnt;
        }
      }
      const volList = Array.from(wb.volNames);
      const prettyWtag = wb.wtag
        .replace(/_\(series\)$/i, '')
        .replace(/_/g, ' ')
        .replace(/\b([a-z])/g, (_, ch) => ch.toUpperCase());
      const wmEntry = packWorkMeta[wb.wtag];
      let cat = 'acg';
      let sub = '经典 / 综合漫改';
      let year = 0;
      let stdCn = '';
      if (Array.isArray(wmEntry) && wmEntry.length >= 2) {
        cat = wmEntry[0] || 'acg';
        sub = wmEntry[1] || '经典 / 综合漫改';
        year = Number(wmEntry[2]) || 0;
        if (typeof wmEntry[3] === 'string' && wmEntry[3].trim()) {
          stdCn = wmEntry[3].trim();
        }
      } else {
        const vStr = volList.join(' ');
        if (/特摄怪兽/.test(vStr)) { cat = 'other'; sub = '特摄与怪兽'; }
        else if (/虚拟主播/.test(vStr)) { cat = 'other'; sub = '虚拟主播 / VTuber'; }
        else if (/欧美动画影视/.test(vStr)) { cat = 'other'; sub = '欧美动画与影视'; }
        else if (/视觉小说/.test(vStr)) { cat = 'game'; sub = '视觉小说 / Galgame'; }
        else if (/主机PC单机|宝可梦|数码宝贝/.test(vStr)) { cat = 'game'; sub = '主机 / PC 单机'; }
        else if (/二游偶像|碧蓝|明日方舟|御城|千年战争|怪物弹珠|智龙迷城|花骑士|赛马娘|米哈游|蔚蓝档案|Fate/.test(vStr)) { cat = 'game'; sub = '二游 / 手游抽卡'; }
        else if (/高达/.test(vStr)) { cat = 'acg'; sub = '机甲 / 科幻 / 赛博'; }
      }
      const cnLabel = stdCn || bestCn || prettyWtag;
      const metaRegion = (Array.isArray(wmEntry) && typeof wmEntry[4] === 'string') ? wmEntry[4] : '';
      const metaFranchise = (Array.isArray(wmEntry) && typeof wmEntry[5] === 'string') ? wmEntry[5] : '';
      const region = inferWorkRegion(wb.wtag, sub, metaRegion);
      const era = getWorkEra(year);
      const fi = getFranchiseInfo(wb.wtag, metaFranchise);
      const obj = {
        wtag: wb.wtag,
        cnLabel,
        origLabel: prettyWtag,
        cat,
        sub,
        year,
        region,
        era,
        franchiseId: fi ? fi.id : '',
        franchiseLabel: fi ? fi.label : '',
        count: wb.indices.length,
        indices: wb.indices,
        searchStr: `${cnLabel} ${prettyWtag} ${wb.wtag} ${sub} ${year || ''} ${aliases.slice(0, 6).join(' ')} ${volList.join(' ')}`.toLowerCase(),
      };
      workCatalog.push(obj);
      workByTag.set(wb.wtag, obj);
    }
    // 自动消歧：若多部不同 wtag 的作品共用同一个简称（如多个奥特曼共用「光之国」、多部迪士尼共用「迪士尼」），自动拼接可读作品原名，彻底杜绝同名迷惑卡片
    const labelFreq = new Map();
    for (const w of workCatalog) {
      labelFreq.set(w.cnLabel, (labelFreq.get(w.cnLabel) || 0) + 1);
    }
    for (const w of workCatalog) {
      if (labelFreq.get(w.cnLabel) > 1) {
        const readable = w.wtag.replace(/_/g, ' ').replace(/\b([a-z])/g, (_, ch) => ch.toUpperCase());
        w.cnLabel = readable.toLowerCase() === w.cnLabel.toLowerCase()
          ? `${w.cnLabel} (${w.wtag})`
          : `${w.cnLabel} · ${readable}`;
        w.searchStr = `${w.cnLabel} ${w.searchStr}`.toLowerCase();
      }
    }

    workCatalog.sort((a, b) => b.count - a.count || a.wtag.localeCompare(b.wtag));
    catCountsCache = { all: workCatalog.length, game: 0, acg: 0, other: 0 };
    for (let i = 0; i < workCatalog.length; i++) {
      const c = workCatalog[i].cat;
      catCountsCache[c] = (catCountsCache[c] || 0) + 1;
    }

    // 自动一次性迁移旧版 pinnedIndices -> 稳定主键 pinnedIds
    if (Array.isArray(cfg.legacyPinnedIndices) && cfg.legacyPinnedIndices.length > 0 && records.length > 0) {
      const migrated = new Set(cfg.pinnedIds);
      for (const oldIdx of cfg.legacyPinnedIndices) {
        if (oldIdx >= 0 && oldIdx < recordIds.length && recordIds[oldIdx]) {
          migrated.add(recordIds[oldIdx]);
        }
      }
      cfg.pinnedIds = Array.from(migrated);
      cfg.legacyPinnedIndices = [];
      saveCfg();
    }
    const __biT3 = performance.now();
    traitsHydrated = (__traitsMissingCnt === 0);
    perfStats.buildIndexMs = Number((__biT3 - __biT0).toFixed(1));
    perfStats.buildPhases = `主循环${(__biT1 - __biT0).toFixed(0)}ms + 唯一表${(__biT2 - __biT1).toFixed(0)}ms + 目录${(__biT3 - __biT2).toFixed(0)}ms`;
    try { scanWorkerInitTimer = setTimeout(() => { scanWorkerInitTimer = null; initScanWorker(); }, 400); } catch {}
  }

  async function hydrateTraitsFromChunksIfNeeded() {
    if (traitsHydrated || !isHotSplitMode || baseRecordCount === 0) return;
    if (traitsHydratePromise && traitsHydrateVer === indexVersion) {
      await traitsHydratePromise;
      return;
    }
    const myVer = indexVersion;
    const run = (async () => {
      let hadError = false;
      try {
        const db = await openDB();
        if (!db.objectStoreNames.contains(DB_CHUNK_STORE)) { db.close(); return; }
        const totalChunks = Math.ceil(baseRecordCount / CHUNK_SIZE);
        await new Promise((resolve) => {
          const tx = db.transaction(DB_CHUNK_STORE, 'readonly');
          const store = tx.objectStore(DB_CHUNK_STORE);
          let done = 0;
          const step = () => { if (++done >= totalChunks) { db.close(); resolve(); } };
          for (let cid = 0; cid < totalChunks; cid++) {
            const req = store.get(`chunk_${cid}`);
            req.onsuccess = () => {
              try {
                if (myVer === indexVersion && !isDestroyed) {
                  if (!req.result) {
                    hadError = true;
                  } else {
                    const arr = typeof req.result === 'string' ? JSON.parse(req.result) : req.result;
                    if (!Array.isArray(arr)) {
                      hadError = true;
                    } else {
                      const base = cid * CHUNK_SIZE;
                      const lim = Math.min(baseRecordCount, base + arr.length);
                      for (let i = base; i < lim; i++) {
                        if (!recordTraits[i] && typeof arr[i - base] === 'string') {
                          recordTraits[i] = extractCharTraits(arr[i - base]);
                        }
                      }
                    }
                  }
                }
              } catch {
                hadError = true;
              }
              step();
            };
            req.onerror = () => { hadError = true; step(); };
          }
        });
        if (myVer === indexVersion && !isDestroyed && !hadError) traitsHydrated = true;
      } catch {
        hadError = true;
      } finally {
        if (traitsHydratePromise === run) {
          traitsHydratePromise = null;
          traitsHydrateVer = -1;
        }
      }
    })();
    traitsHydratePromise = run;
    traitsHydrateVer = myVer;
    await run;
    if (!traitsHydrated && !isDestroyed && myVer !== indexVersion && isHotSplitMode && baseRecordCount > 0) {
      await hydrateTraitsFromChunksIfNeeded();
    }
  }

  // -------------------- 独立 Web Worker 后台扫描引擎（线程 + V8堆内存硬隔离，不支持时自动降级主线程） --------------------
  function terminateScanWorker() {
    if (scanWorkerInitTimer) { clearTimeout(scanWorkerInitTimer); scanWorkerInitTimer = null; }
    if (scanWorker) {
      try { scanWorker.terminate(); } catch {}
      scanWorker = null;
    }
    scanWorkerReady = false;
    for (const [, p] of scanWorkerPending.entries()) {
      try { p.resolve({ __stale: true }); } catch {}
    }
    scanWorkerPending.clear();
  }

  function initScanWorker() {
    terminateScanWorker();
    if (records.length < 2000) return;
    const Wk = topWin.Worker || (typeof Worker === 'function' ? Worker : null);
    const Bl = topWin.Blob || (typeof Blob === 'function' ? Blob : null);
    const Ur = topWin.URL || (typeof URL !== 'undefined' ? URL : null);
    if (!Wk || !Bl || !Ur || typeof Ur.createObjectURL !== 'function') return;
    try {
      const workerSrc = `
        let recs = [], wtags = [], cids = [], volNames = [];
        let bigramMap = new Map(), shortList = [], uniqueBaseFullNames = new Set();
        let scanStamp = new Uint32Array(0), scanEpoch = 0;
        const wholeWordReCache = new Map();
        const RE_SKIN = /(泳装|比基尼|水着|私服|便服|常服|校服|制服|花嫁|婚纱|新娘|礼服|晚礼服|万圣|圣诞|新年|春节|正月|情人节|女仆|兔女郎|旗袍|浴衣|和服|睡衣|运动服|体操服|舞台|演出|战斗服|装甲|联动|初始|衣装|一破|二破|三破|满破|灵基|再临|夏装|冬装|秋装|春装|日常|打工|客服|面具|形态|变身|觉醒|律者|幼年|成年|五年后|赛车|偶像|乐队|泳池|温泉|校园|女巫|修女|护士|警服|军服|西装|斗篷|cos|ver\\.|lv\\.)/i;
        function escapeRe(s){ return s.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&'); }
        const RE_HAS_CJK_W = /[\u4e00-\u9fff\u3040-\u30ff]/;
        function matchKey(kw, text, textLower, cs, ww){
          if(!kw) return false;
          if(ww && !RE_HAS_CJK_W.test(kw)){
            const ck = (cs?'1|':'0|') + kw;
            let re = wholeWordReCache.get(ck);
            if(!re){ if(wholeWordReCache.size>2048) wholeWordReCache.clear(); re = new RegExp('\\\\b'+escapeRe(kw)+'\\\\b', cs?'':'i'); wholeWordReCache.set(ck, re); }
            return re.test(text);
          }
          return cs ? text.includes(kw) : textLower.includes(kw.toLowerCase());
        }
        self.onmessage = function(ev){
          const msg = ev.data || {};
          if(msg.type === 'init'){
            recs = msg.recs || []; wtags = msg.wtags || []; cids = msg.cids || []; volNames = msg.volNames || [];
            uniqueBaseFullNames = new Set(msg.uniqueBase || []);
            bigramMap = new Map(); shortList = []; scanStamp = new Uint32Array(recs.length); scanEpoch = 0;
            for(let i=0;i<recs.length;i++){
              const keys = recs[i][1];
              if(!Array.isArray(keys)) continue;
              let addedShort = false, bg0='', bg1='', bg2='', bg3='', bgExtra=null, bgCnt=0;
              for(let j=0;j<keys.length;j++){
                const k = keys[j];
                if(typeof k !== 'string' || !k) continue;
                const kl = k.toLowerCase();
                if(kl.length === 1){ if(!addedShort){ shortList.push(i); addedShort=true; } }
                else {
                  const bg = kl.slice(0,2);
                  let dup = (bgCnt>0&&bg===bg0)||(bgCnt>1&&bg===bg1)||(bgCnt>2&&bg===bg2)||(bgCnt>3&&bg===bg3)||(bgExtra&&bgExtra.has(bg));
                  if(!dup){
                    if(bgCnt===0)bg0=bg; else if(bgCnt===1)bg1=bg; else if(bgCnt===2)bg2=bg; else if(bgCnt===3)bg3=bg; else { if(!bgExtra)bgExtra=new Set(); bgExtra.add(bg); }
                    bgCnt++;
                    let arr = bigramMap.get(bg);
                    if(!arr){ arr=[]; bigramMap.set(bg, arr); }
                    arr.push(i);
                  }
                }
              }
            }
            self.postMessage({ type: 'ready' });
            return;
          }
          if(msg.type === 'scan'){
            const t0 = performance.now();
            const text = msg.text || '';
            if(!text || recs.length === 0){ self.postMessage({ type:'scanRes', id: msg.id, hits: [], candidates: 0, ms: 0 }); return; }
            const textLower = text.toLowerCase();
            const scopeSet = (msg.scopeWorks && msg.scopeWorks.length > 0) ? new Set(msg.scopeWorks) : null;
            const blockedSet = (msg.blockedIds && msg.blockedIds.length > 0) ? new Set(msg.blockedIds) : null;
            scanEpoch++; if(scanEpoch >= 0xfffffff0){ scanStamp.fill(0); scanEpoch = 1; }
            const epoch = scanEpoch;
            const candidates = [];
            for(let s=0;s<shortList.length;s++){ const idx=shortList[s]; if(scanStamp[idx]!==epoch){ scanStamp[idx]=epoch; candidates.push(idx); } }
            const seenBg = new Set();
            for(let i=0;i<textLower.length-1;i++){
              const bg = textLower.slice(i,i+2);
              if(seenBg.has(bg)) continue;
              seenBg.add(bg);
              const bucket = bigramMap.get(bg);
              if(bucket) for(let b=0;b<bucket.length;b++){ const idx=bucket[b]; if(scanStamp[idx]!==epoch){ scanStamp[idx]=epoch; candidates.push(idx); } }
            }
            const hits = [];
            for(let c=0;c<candidates.length;c++){
              const idx = candidates[c];
              if(scopeSet && !scopeSet.has(wtags[idx])) continue;
              if(blockedSet && blockedSet.has(cids[idx])) continue;
              const r = recs[idx], name = r[0], keys = r[1], sec = r[2], flags = r[3]||0, volIdx = r[4]||0;
              const cs = Boolean(flags & 1), ww = Boolean(flags & 2);
              const matchedKeys = [];
              for(let j=0;j<keys.length;j++) if(matchKey(keys[j], text, textLower, cs, ww)) matchedKeys.push(keys[j]);
              if(matchedKeys.length === 0) continue;
              if(Array.isArray(sec) && sec.length > 0){
                const isBase = name.indexOf('（')===-1 && name.indexOf('(')===-1;
                let secHit = isBase && matchedKeys.some((mk) => uniqueBaseFullNames.has(String(mk).trim().toLowerCase()));
                if(!secHit){ for(let s=0;s<sec.length;s++){ if(matchKey(sec[s], text, textLower, cs, ww)){ secHit=true; break; } } }
                if(!secHit) continue;
              }
              hits.push({ idx, cid: cids[idx], name, matchedKeys, wtag: wtags[idx]||'', volName: volNames[volIdx]||'', pinned: false });
            }
            const allKeys = Array.from(new Set(hits.flatMap(h => h.matchedKeys.map(k => k.toLowerCase())))).sort((a,b)=>b.length-a.length);
            const standalone = new Map();
            for(const k of allKeys){
              const parents = allKeys.filter(lk => lk.length > k.length && lk.includes(k));
              if(parents.length === 0){ standalone.set(k, true); continue; }
              let stripped = textLower;
              for(const lp of parents) stripped = stripped.split(lp).join(' ');
              standalone.set(k, stripped.includes(k));
            }
            const filtered = [];
            for(const h of hits){
              const validKeys = h.matchedKeys.filter(k => standalone.get(k.toLowerCase()));
              if(validKeys.length === 0) continue;
              const recSec = recs[h.idx][2] || [];
              const mParen = h.name.match(/[（(]([^）)]+)[）)]/);
              const parenTag = mParen && mParen[1] ? mParen[1].trim().toLowerCase() : '';
              const topWorkSec = new Set(recSec.slice(0,2).map(s => String(s).toLowerCase()));
              const isWorkDisambig = Boolean(parenTag && topWorkSec.has(parenTag) && !RE_SKIN.test(parenTag));
              const isSkin = Boolean(mParen && !isWorkDisambig);
              const skinExplicit = Boolean(isSkin && parenTag.length >= 2 && textLower.includes(parenTag));
              filtered.push({ ...h, matchedKeys: validKeys, isSkin, skinExplicit, maxKeyLen: Math.max(...validKeys.map(k => k.length)) });
            }
            filtered.sort((a,b) => {
              const pa = a.skinExplicit?0:(!a.isSkin?1:2), pb = b.skinExplicit?0:(!b.isSkin?1:2);
              return pa - pb || b.maxKeyLen - a.maxKeyLen || a.idx - b.idx;
            });
            let out = filtered;
            if(msg.smartSkinFilter){
              const baseKeys = new Set();
              for(const h of filtered) if(!h.isSkin) for(const k of h.matchedKeys) baseKeys.add(k.toLowerCase());
              out = filtered.filter(h => (!h.isSkin || h.skinExplicit) ? true : !h.matchedKeys.every(k => baseKeys.has(k.toLowerCase())));
            }
            self.postMessage({ type: 'scanRes', id: msg.id, hits: out, candidates: candidates.length, ms: Number((performance.now()-t0).toFixed(2)) });
          }
        };
      `;
      const blob = new Bl([workerSrc], { type: 'application/javascript' });
      const blobUrl = Ur.createObjectURL(blob);
      const w = new Wk(blobUrl);
      setTimeout(() => { try { Ur.revokeObjectURL(blobUrl); } catch {} }, 5000);
      w.onmessage = (ev) => {
        const d = ev.data || {};
        if (d.type === 'ready') {
          scanWorkerReady = true;
        } else if (d.type === 'scanRes') {
          const p = scanWorkerPending.get(d.id);
          if (p) {
            scanWorkerPending.delete(d.id);
            perfStats.lastScanCandidates = d.candidates || 0;
            perfStats.lastScanMs = d.ms || 0;
            p.resolve(d.hits || []);
          }
        }
      };
      w.onerror = () => { terminateScanWorker(); };
      scanWorker = w;
      const compactRecs = new Array(records.length);
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        compactRecs[i] = [r[0], r[1], r[2], r[4] || 0, r[5] || 0];
      }
      w.postMessage({
        type: 'init',
        recs: compactRecs,
        wtags: recordWorkTag,
        cids: recordIds,
        volNames: (packMeta && packMeta.volumes) || [],
        uniqueBase: Array.from(uniqueBaseFullNames),
      });
    } catch {
      terminateScanWorker();
    }
  }

  async function scanTextForMatchesAsync(text) {
    if (!text || records.length === 0) return [];
    if (scanWorker && scanWorkerReady) {
      const reqVer = indexVersion;
      const res = await new Promise((resolve) => {
        const id = ++scanWorkerReqId;
        const timer = setTimeout(() => {
          if (scanWorkerPending.has(id)) {
            scanWorkerPending.delete(id);
            resolve({ __stale: true });
          }
        }, 1500);
        scanWorkerPending.set(id, {
          resolve: (payload) => {
            clearTimeout(timer);
            resolve(payload);
          },
        });
        try {
          scanWorker.postMessage({
            type: 'scan',
            id,
            text,
            scopeWorks: cfg.scopeWorks,
            blockedIds: cfg.blockedIds,
            smartSkinFilter: cfg.smartSkinFilter,
          });
        } catch {
          clearTimeout(timer);
          scanWorkerPending.delete(id);
          resolve({ __stale: true });
        }
      });
      // 若期间索引已切换或 Worker 被终止，在微任务后用全新主线程索引重扫，绝不返回旧索引的错位命中
      if (!Array.isArray(res) || reqVer !== indexVersion) {
        return scanTextForMatches(text);
      }
      return res;
    }
    return scanTextForMatches(text);
  }


  // -------------------- 增量合并去重（支持标准酒馆世界书 JSON 与数据包 JSON） --------------------
  function normalizeImportedRecords(parsed, sourceName = '增量导入') {
    // 1. 紧凑数据包格式 { records: [...] }
    if (parsed && Array.isArray(parsed.records)) {
      return {
        volumes: Array.isArray(parsed.volumes) ? parsed.volumes : [sourceName],
        workMeta: (parsed.workMeta && typeof parsed.workMeta === 'object') ? parsed.workMeta : {},
        workTaxonomy: (parsed.workTaxonomy && typeof parsed.workTaxonomy === 'object') ? parsed.workTaxonomy : {},
        records: parsed.records,
        outfits: Array.isArray(parsed.outfits) ? parsed.outfits : [],
      };
    }
    // 2. 标准 SillyTavern 世界书格式 { entries: { "0": {...}, ... } }
    if (parsed && parsed.entries && typeof parsed.entries === 'object') {
      const list = Array.isArray(parsed.entries)
        ? parsed.entries
        : Object.values(parsed.entries);
      const out = [];
      for (const e of list) {
        if (!e || e.disable) continue;
        const name = (e.comment || e.name || '').trim();
        const keys = Array.isArray(e.key) ? e.key.filter((k) => typeof k === 'string' && k.trim()) : [];
        const sec = Array.isArray(e.keysecondary) ? e.keysecondary.filter((k) => typeof k === 'string' && k.trim()) : [];
        const content = typeof e.content === 'string' ? e.content : '';
        if (!content || keys.length === 0) continue;
        let flags = 0;
        if (e.caseSensitive === true) flags |= 1;
        if (e.matchWholeWords === true) flags |= 2;
        out.push([name || keys[0], keys, sec, content, flags, 0]);
      }
      return { volumes: [sourceName], records: out };
    }
    throw new Error('未识别的 JSON 格式（支持本脚本数据包 JSON 或标准酒馆世界书 JSON）');
  }

  function mergePackRecords(incoming, overwriteExisting = false, sourceRecords = null, basePackOverride = null) {
    const baseVolumes = (basePackOverride && Array.isArray(basePackOverride.volumes))
      ? [...basePackOverride.volumes]
      : (packMeta && Array.isArray(packMeta.volumes) ? [...packMeta.volumes] : []);
    const srcArr = (basePackOverride && Array.isArray(basePackOverride.records))
      ? basePackOverride.records
      : (Array.isArray(sourceRecords) ? sourceRecords : records);
    const baseRecords = srcArr.map((r) => [...r]);

    const cidToIdx = new Map();
    for (let i = 0; i < baseRecords.length; i++) {
      const cid = computeCanonicalId(baseRecords[i]);
      if (!cidToIdx.has(cid)) cidToIdx.set(cid, i);
    }

    const volMap = new Map();
    baseVolumes.forEach((v, idx) => volMap.set(v, idx));
    const ensureVolIdx = (vname) => {
      const vn = vname || '增量扩展';
      if (volMap.has(vn)) return volMap.get(vn);
      const next = baseVolumes.length;
      baseVolumes.push(vn);
      volMap.set(vn, next);
      return next;
    };

    let added = 0;
    let updated = 0;
    let skipped = 0;
    let rejected = 0;
    let riskyOneChar = 0;

    for (const rawRec of incoming.records) {
      const cleanName = String(rawRec[0] || '').trim();
      const cleanKeys = Array.from(new Set((Array.isArray(rawRec[1]) ? rawRec[1] : []).map((k) => String(k || '').trim()).filter(Boolean)));
      const cleanSec = Array.from(new Set((Array.isArray(rawRec[2]) ? rawRec[2] : []).map((k) => String(k || '').trim()).filter(Boolean)));
      const cleanContent = String(rawRec[3] || '').trim();

      if (!cleanContent || cleanKeys.length === 0 || cleanName.includes('目录说明')) {
        rejected++;
        continue;
      }
      if (cleanSec.length === 0 && cleanKeys.some((k) => k.length === 1)) {
        riskyOneChar++;
      }

      const srcVolName = (incoming.volumes && incoming.volumes[rawRec[5] || 0]) || '增量扩展';
      const newRec = [cleanName || cleanKeys[0], cleanKeys, cleanSec, cleanContent, rawRec[4] || 0, ensureVolIdx(srcVolName)];
      const cid = computeCanonicalId(newRec);
      const existIdx = cidToIdx.has(cid) ? cidToIdx.get(cid) : -1;

      if (existIdx >= 0) {
        if (overwriteExisting) {
          baseRecords[existIdx] = newRec;
          updated++;
        } else {
          skipped++;
        }
      } else {
        const idx = baseRecords.length;
        baseRecords.push(newRec);
        cidToIdx.set(cid, idx);
        added++;
      }
    }

    // 同步合并去重服装区（按 otag::name）
    const srcOutfits = (basePackOverride && Array.isArray(basePackOverride.outfits)) ? basePackOverride.outfits : outfits;
    const baseOutfits = Array.isArray(srcOutfits) ? srcOutfits.map((o) => [...o]) : [];
    const oidMap = new Map();
    for (let i = 0; i < baseOutfits.length; i++) oidMap.set(computeOutfitId(baseOutfits[i]), i);
    if (Array.isArray(incoming.outfits)) {
      for (let i = 0; i < incoming.outfits.length; i++) {
        const incO = incoming.outfits[i];
        if (!Array.isArray(incO) || !incO[0]) continue;
        const oid = computeOutfitId(incO);
        if (oidMap.has(oid)) {
          if (overwriteExisting) baseOutfits[oidMap.get(oid)] = [...incO];
        } else {
          oidMap.set(oid, baseOutfits.length);
          baseOutfits.push([...incO]);
        }
      }
    }
    const mergedPack = {
      schemaVersion: PACK_SCHEMA_VERSION,
      idRule: 'ctag::name',
      version: `merged-${new Date().toISOString().slice(0, 10)}`,
      updatedAt: new Date().toISOString().slice(0, 10),
      count: baseRecords.length,
      volumes: baseVolumes,
      workMeta: (() => {
        const cleanWm = {};
        const srcWm = (basePackOverride && basePackOverride.workMeta)
          ? basePackOverride.workMeta
          : ((lastLoadedPackRef && lastLoadedPackRef.workMeta) ? lastLoadedPackRef.workMeta : basePackWorkMeta);
        for (const [wk, wv] of Object.entries(srcWm || {})) {
          if (wk !== 'diy_custom' && !wk.startsWith('diy_')) cleanWm[wk] = wv;
        }
        for (const [wk, wv] of Object.entries(incoming.workMeta || {})) {
          if (wk !== 'diy_custom' && !wk.startsWith('diy_')) cleanWm[wk] = wv;
        }
        return cleanWm;
      })(),
      workTaxonomy: {
        ...((basePackOverride && basePackOverride.workTaxonomy) || (lastLoadedPackRef && lastLoadedPackRef.workTaxonomy) || basePackWorkTaxonomy || {}),
        ...((incoming && incoming.workTaxonomy) || {}),
      },
      records: baseRecords,
      outfits: baseOutfits,
      outfitsCount: baseOutfits.length,
    };

    return { mergedPack, added, updated, skipped, rejected, riskyOneChar };
  }

  function deduplicateCurrentRecords(sourceRecords = null) {
    const srcArr = Array.isArray(sourceRecords) ? sourceRecords : records;
    const byId = new Map();
    const order = [];
    let removed = 0;
    for (const rec of srcArr) {
      const cid = computeCanonicalId(rec);
      if (byId.has(cid)) {
        removed++;
        const prev = byId.get(cid);
        const [winner, loser] = recordRichness(rec) > recordRichness(prev) ? [rec, prev] : [prev, rec];
        const mKeys = Array.from(new Set([...(winner[1] || []), ...(loser[1] || [])]));
        const mSec = Array.from(new Set([...(winner[2] || []), ...(loser[2] || [])]));
        byId.set(cid, [winner[0], mKeys, mSec, winner[3], winner[4], winner[5]]);
      } else {
        byId.set(cid, rec);
        order.push(cid);
      }
    }
    const clean = order.map((cid) => byId.get(cid));
    return {
      removed,
      cleanPack: {
        schemaVersion: PACK_SCHEMA_VERSION,
        idRule: 'ctag::name',
        version: `dedup-${new Date().toISOString().slice(0, 10)}`,
        updatedAt: new Date().toISOString().slice(0, 10),
        count: clean.length,
        volumes: (packMeta && packMeta.volumes) || [],
        workMeta: { ...(basePackWorkMeta || {}) },
      workTaxonomy: { ...(basePackWorkTaxonomy || {}) },
        records: clean,
        outfits,
      },
    };
  }

  // -------------------- 毫秒级精确匹配（支持按作品限定作用域） --------------------
  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  const RE_HAS_CJK = /[\u4e00-\u9fff\u3040-\u30ff]/;
  function matchSingleKey(keyword, text, textLower, caseSensitive, matchWholeWords) {
    if (!keyword) return false;
    if (matchWholeWords && !RE_HAS_CJK.test(keyword)) {
      const ck = (caseSensitive ? '1|' : '0|') + keyword;
      let re = wholeWordReCache.get(ck);
      if (!re) {
        if (wholeWordReCache.size > 2048) wholeWordReCache.clear();
        re = new RegExp(`\\b${escapeRegExp(keyword)}\\b`, caseSensitive ? '' : 'i');
        wholeWordReCache.set(ck, re);
      }
      return re.test(text);
    }
    return caseSensitive ? text.includes(keyword) : textLower.includes(keyword.toLowerCase());
  }

  const RE_SKIN_PAREN_GLOBAL = /(泳装|比基尼|水着|私服|便服|常服|校服|制服|花嫁|婚纱|新娘|礼服|晚礼服|万圣|圣诞|新年|春节|正月|情人节|女仆|兔女郎|旗袍|浴衣|和服|睡衣|运动服|体操服|舞台|演出|战斗服|装甲|联动|初始|衣装|一破|二破|三破|满破|灵基|再临|夏装|冬装|秋装|春装|日常|打工|客服|面具|形态|变身|觉醒|律者|幼年|成年|五年后|赛车|偶像|乐队|泳池|温泉|校园|女巫|修女|护士|警服|军服|西装|斗篷|cos|ver\.|lv\.)/i;

  function describeCharTriggerInfo(idx) {
    const rec = records[idx];
    if (!rec) return null;
    const name = String(rec[0] || '');
    const keys = Array.isArray(rec[1]) ? rec[1].filter(Boolean) : [];
    const sec = Array.isArray(rec[2]) ? rec[2].filter(Boolean) : [];
    const content = String(rec[3] || '');
    const flags = rec[4] || 0;
    const cs = Boolean(flags & 1);
    const ww = Boolean(flags & 2);
    const isBaseChar = !name.includes('（') && !name.includes('(');
    const directPassKeys = isBaseChar
      ? keys.filter((k) => uniqueBaseFullNames.has(String(k).trim().toLowerCase()))
      : [];
    const mParen = name.match(/[（(]([^）)]+)[）)]/);
    const parenTag = mParen && mParen[1] ? mParen[1].trim() : '';
    const topWorkSec = new Set(sec.slice(0, 2).map((s) => String(s).toLowerCase()));
    const isWorkDisambig = Boolean(parenTag && topWorkSec.has(parenTag.toLowerCase()) && !RE_SKIN_PAREN_GLOBAL.test(parenTag));
    const isSkin = Boolean(mParen && !isWorkDisambig);

    let ruleSummary = '';
    if (sec.length === 0) {
      ruleSummary = '无辅助词限制（命中任一主触发词即触发）';
    } else if (directPassKeys.length > 0) {
      ruleSummary = `全名「${directPassKeys.slice(0, 2).join(' / ')}」免辅助词直通；其余简称需同时命中辅助词`;
    } else {
      ruleSummary = '需同时命中：主触发词 + 任一辅助词';
    }
    if (isSkin) {
      ruleSummary += `；皮肤条目（防刷屏开启时需正文点名「${parenTag}」）`;
    }
    if (cs || ww) {
      ruleSummary += `；高级限制：${[cs ? '区分大小写' : '', ww ? '整词匹配' : ''].filter(Boolean).join(' + ')}`;
    }
    return {
      idx,
      name,
      keys,
      sec,
      directPassKeys,
      isSkin,
      isWorkDisambig,
      parenTag,
      caseSensitive: cs,
      matchWholeWords: ww,
      content,
      ruleSummary,
    };
  }

  function buildTriggerDetailHTML(info, matchedKeys = null) {
    if (!info) return '';
    const mkSet = new Set((matchedKeys || []).map((k) => String(k).toLowerCase()));
    const dpSet = new Set((info.directPassKeys || []).map((k) => String(k).toLowerCase()));
    const renderKeyBadges = (arr, highlightMatched) => {
      if (!arr || arr.length === 0) return '<span class="fg-muted">无</span>';
      return arr.map((k) => {
        const kl = String(k).toLowerCase();
        const isDirect = highlightMatched && dpSet.has(kl);
        const isHit = highlightMatched && mkSet.has(kl);
        const cls = (isHit || isDirect) ? 'fg-kw-badge direct' : 'fg-kw-badge';
        const prefix = isHit ? '✓ ' : (isDirect ? '★ ' : '');
        return `<span class="${cls}">${prefix}${escapeHtml(k)}</span>`;
      }).join('');
    };
    return `
      <div class="fg-kw-drawer-sec"><strong>触发规则：</strong><span class="fg-muted">${escapeHtml(info.ruleSummary)}</span></div>
      ${matchedKeys && matchedKeys.length > 0 ? `<div class="fg-kw-drawer-sec"><strong>本次命中词：</strong>${renderKeyBadges(matchedKeys, true)}</div>` : ''}
      <div class="fg-kw-drawer-sec"><strong>全部主触发词（${info.keys.length}）：</strong>${renderKeyBadges(info.keys, true)}</div>
      <div class="fg-kw-drawer-sec"><strong>全部辅助条件词（${info.sec.length}）：</strong>${renderKeyBadges(info.sec, false)}</div>
      <div class="fg-kw-drawer-sec"><strong>写入世界书内容：</strong><pre>${escapeHtml(info.content)}</pre></div>
    `;
  }

  function scanTextForMatches(text) {
    if (!text || records.length === 0) return [];
    const __scT0 = performance.now();
    const textLower = text.toLowerCase();
    const scopeSet = cfg.scopeWorks.length > 0 ? new Set(cfg.scopeWorks) : null;
    const blockedSet = cfg.blockedIds.length > 0 ? new Set(cfg.blockedIds) : null;

    if (scanStamp.length !== records.length) scanStamp = new Uint32Array(records.length);
    scanEpoch++;
    if (scanEpoch >= 0xfffffff0) { scanStamp.fill(0); scanEpoch = 1; }
    const epoch = scanEpoch;
    const candidates = [];

    for (let s = 0; s < shortList.length; s++) {
      const idx = shortList[s];
      if (scanStamp[idx] !== epoch) {
        scanStamp[idx] = epoch;
        candidates.push(idx);
      }
    }

    const seenTextBg = new Set();
    const len = textLower.length;
    for (let i = 0; i < len - 1; i++) {
      const bg = textLower.slice(i, i + 2);
      if (seenTextBg.has(bg)) continue;
      seenTextBg.add(bg);
      const bucket = bigramMap.get(bg);
      if (bucket) {
        for (let b = 0; b < bucket.length; b++) {
          const idx = bucket[b];
          if (scanStamp[idx] !== epoch) {
            scanStamp[idx] = epoch;
            candidates.push(idx);
          }
        }
      }
    }

    perfStats.lastScanCandidates = candidates.length;
    const hits = [];
    for (let c = 0; c < candidates.length; c++) {
      const idx = candidates[c];
      if (scopeSet && !scopeSet.has(recordWorkTag[idx])) continue;
      if (blockedSet && blockedSet.has(recordIds[idx])) continue;

      const rec = records[idx];
      const name = rec[0];
      const keys = rec[1];
      const sec = rec[2];
      const flags = rec[4] || 0;
      const volIdx = rec[5] || 0;
      const cs = Boolean(flags & 1);
      const ww = Boolean(flags & 2);

      const matchedKeys = [];
      for (let j = 0; j < keys.length; j++) {
        const k = keys[j];
        if (matchSingleKey(k, text, textLower, cs, ww)) {
          matchedKeys.push(k);
        }
      }
      if (matchedKeys.length === 0) continue;

      if (Array.isArray(sec) && sec.length > 0) {
        const isBaseChar = !name.includes('（') && !name.includes('(');
        let secHit = isBaseChar && matchedKeys.some((mk) => uniqueBaseFullNames.has(String(mk).trim().toLowerCase()));
        if (!secHit) {
          for (let s = 0; s < sec.length; s++) {
            if (matchSingleKey(sec[s], text, textLower, cs, ww)) {
              secHit = true;
              break;
            }
          }
        }
        if (!secHit) continue;
      }

      hits.push({
        idx,
        cid: recordIds[idx],
        name,
        matchedKeys,
        wtag: recordWorkTag[idx] || '',
        volName: (packMeta && packMeta.volumes[volIdx]) || '',
        pinned: false,
      });
    }

    // 1) 长词吞噬短子串去重
    const allMatchedKeys = Array.from(
      new Set(hits.flatMap((h) => h.matchedKeys.map((k) => k.toLowerCase())))
    ).sort((a, b) => b.length - a.length);

    const keyHasStandaloneOccurrence = new Map();
    for (const k of allMatchedKeys) {
      const longerParents = allMatchedKeys.filter((lk) => lk.length > k.length && lk.includes(k));
      if (longerParents.length === 0) {
        keyHasStandaloneOccurrence.set(k, true);
        continue;
      }
      let stripped = textLower;
      for (const lp of longerParents) {
        stripped = stripped.split(lp).join(' ');
      }
      keyHasStandaloneOccurrence.set(k, stripped.includes(k));
    }

    const filteredHits = [];
    for (const h of hits) {
      const validKeys = h.matchedKeys.filter((k) => keyHasStandaloneOccurrence.get(k.toLowerCase()));
      if (validKeys.length === 0) continue;
      const recSec = (records[h.idx] && records[h.idx][2]) || [];
      const secLowerSet = new Set(recSec.map((s) => String(s).toLowerCase()));
      const mParen = h.name.match(/[（(]([^）)]+)[）)]/);
      const parenTag = mParen && mParen[1] ? mParen[1].trim().toLowerCase() : '';
      const topWorkSec = new Set(recSec.slice(0, 2).map((s) => String(s).toLowerCase()));
      const isWorkDisambig = Boolean(parenTag && topWorkSec.has(parenTag) && !RE_SKIN_PAREN_GLOBAL.test(parenTag));
      const isSkin = Boolean(mParen && !isWorkDisambig);
      let skinExplicit = false;
      if (isSkin && parenTag.length >= 2 && textLower.includes(parenTag)) {
        skinExplicit = true;
      }
      filteredHits.push({
        ...h,
        matchedKeys: validKeys,
        isSkin,
        skinExplicit,
        maxKeyLen: Math.max(...validKeys.map((k) => k.length)),
      });
    }

    filteredHits.sort((a, b) => {
      const pa = a.skinExplicit ? 0 : (!a.isSkin ? 1 : 2);
      const pb = b.skinExplicit ? 0 : (!b.isSkin ? 1 : 2);
      return pa - pb || b.maxKeyLen - a.maxKeyLen || a.idx - b.idx;
    });

    if (cfg.smartSkinFilter) {
      const baseMatchedPrimary = new Set();
      for (const h of filteredHits) {
        if (!h.isSkin) {
          for (const k of h.matchedKeys) baseMatchedPrimary.add(k.toLowerCase());
        }
      }
      return filteredHits.filter((h) => {
        if (!h.isSkin || h.skinExplicit) return true;
        return !h.matchedKeys.every((k) => baseMatchedPrimary.has(k.toLowerCase()));
      });
    }

    perfStats.lastScanMs = Number((performance.now() - __scT0).toFixed(2));
    return filteredHits;
  }

  function scanBlockedHitsInText(text) {
    if (!text || !Array.isArray(cfg.blockedIds) || cfg.blockedIds.length === 0 || records.length === 0) return [];
    const textLower = text.toLowerCase();
    const out = [];
    for (const bid of cfg.blockedIds) {
      const idx = idToIdx.get(bid);
      if (idx === undefined || idx < 0 || idx >= records.length) continue;
      const rec = records[idx];
      const name = rec[0];
      const keys = rec[1] || [];
      const sec = rec[2] || [];
      const flags = rec[4] || 0;
      const cs = Boolean(flags & 1);
      const ww = Boolean(flags & 2);
      const matchedKeys = [];
      for (let j = 0; j < keys.length; j++) {
        if (matchSingleKey(keys[j], text, textLower, cs, ww)) matchedKeys.push(keys[j]);
      }
      if (matchedKeys.length === 0) continue;
      if (Array.isArray(sec) && sec.length > 0) {
        const isBaseChar = !name.includes('（') && !name.includes('(');
        let secHit = isBaseChar && matchedKeys.some((mk) => uniqueBaseFullNames.has(String(mk).trim().toLowerCase()));
        if (!secHit) {
          for (let s = 0; s < sec.length; s++) {
            if (matchSingleKey(sec[s], text, textLower, cs, ww)) { secHit = true; break; }
          }
        }
        if (!secHit) continue;
      }
      out.push({ cid: bid, idx, name, matchedKeys });
    }
    return out;
  }

  function snapshotBatchUndo(desc) {
    lastBatchUndo = {
      pinnedIds: [...(cfg.pinnedIds || [])],
      blockedIds: [...(cfg.blockedIds || [])],
      desc: desc || '上次操作',
    };
  }

  // -------------------- 读取最近楼层文本 --------------------
  function formatFloorLabel(floorIds) {
    if (!Array.isArray(floorIds) || floorIds.length === 0) return '无有效楼层';
    if (floorIds.length === 1) {
      return floorIds[0] === 0 ? '第 0 楼（开场白）' : `第 ${floorIds[0]} 楼`;
    }
    return `第 ${floorIds.join('、')} 楼`;
  }

  async function getRecentChatPayload(depth, scanRole = 'assistant', skipGreeting = cfg.skipGreeting !== false) {
    const wantRole = scanRole === 'all' ? 'all' : 'assistant';
    const wantDepth = Math.max(1, Number(depth) || 1);
    const formatEntry = (id, role, text) => {
      const tag = role === 'assistant' ? 'AI输出' : (role === 'user' ? '玩家输入' : '系统');
      const floorHint = id === 0 ? '第0楼·开场白' : `第${id}楼`;
      return `[${floorHint} · ${tag}]\n${text}`;
    };

    const ctx = getSTContext();
    const ctxChat = (ctx && Array.isArray(ctx.chat)) ? ctx.chat : null;
    const ctxLastId = (ctxChat && ctxChat.length > 0) ? (ctxChat.length - 1) : -1;

    let apiLastId = -1;
    try {
      if (typeof getLastMessageId === 'function') {
        const lid = Number(getLastMessageId());
        if (Number.isInteger(lid) && lid >= 0) apiLastId = lid;
      }
    } catch {}

    // 永远取 getLastMessageId() 与 ctx.chat 末尾的最大值，避免过期 0 值把扫描钉死在第一楼
    const lastId = Math.max(apiLastId, ctxLastId);
    const shouldSkipZero = Boolean(skipGreeting && lastId > 0);
    let skippedGreeting = false;

    // 尝试 1：酒馆助手 getChatMessages（严格按 message_id 升序排列后再取末尾）
    try {
      if (typeof getChatMessages === 'function') {
        let msgs = [];
        if (lastId >= 0) {
          const minStart = shouldSkipZero ? 1 : 0;
          let endId = lastId;
          let step = wantRole === 'assistant' ? Math.max(wantDepth * 4 + 4, 16) : wantDepth + 6;
          const collected = [];
          for (let round = 0; round < 6 && endId >= minStart; round++) {
            const startId = Math.max(minStart, endId - step + 1);
            const batch = await getChatMessages(`${startId}-${endId}`, {
              role: wantRole,
              hide_state: 'unhidden',
            });
            if (Array.isArray(batch) && batch.length > 0) {
              collected.unshift(...batch);
              const validCnt = collected.filter((m) => {
                if (!m || typeof m.message !== 'string' || !m.message.trim()) return false;
                if (shouldSkipZero && Number(m.message_id) === 0) return false;
                if (wantRole === 'assistant' && m.role && m.role !== 'assistant') return false;
                return true;
              }).length;
              if (validCnt >= wantDepth) break;
            }
            if (startId <= minStart) break;
            endId = startId - 1;
            step *= 2;
          }
          msgs = collected;
        } else {
          msgs = await getChatMessages(-1, { role: wantRole, hide_state: 'unhidden' });
        }

        if (Array.isArray(msgs) && msgs.length > 0) {
          const normalized = [];
          for (const m of msgs) {
            if (!m || typeof m.message !== 'string' || !m.message.trim()) continue;
            const mid = Number(m.message_id);
            const safeId = Number.isFinite(mid) ? mid : -1;
            if (shouldSkipZero && safeId === 0) {
              skippedGreeting = true;
              continue;
            }
            if (wantRole === 'assistant' && m.role && m.role !== 'assistant') continue;
            normalized.push({ id: safeId, role: m.role || 'assistant', text: m.message });
          }
          // 强制升序，彻底杜绝倒序返回时 .slice(-depth) 误取最旧楼层（第0/1楼）
          normalized.sort((a, b) => a.id - b.id);
          const picked = normalized.slice(-wantDepth);
          const maxPickedId = picked.length > 0 ? picked[picked.length - 1].id : -1;

          // 如果 ctx.chat 存在更新的有效楼层而 getChatMessages 返回落后，继续走 ctx.chat 兜底
          let ctxHasNewer = false;
          if (ctxChat && ctxLastId > maxPickedId) {
            for (let i = ctxLastId; i > Math.max(maxPickedId, shouldSkipZero ? 0 : -1); i--) {
              const cm = ctxChat[i];
              if (!cm || cm.is_system || typeof cm.mes !== 'string' || !cm.mes.trim()) continue;
              const crole = cm.is_user ? 'user' : 'assistant';
              if (wantRole === 'assistant' && crole !== 'assistant') continue;
              ctxHasNewer = true;
              break;
            }
          }

          if (picked.length > 0 && !ctxHasNewer) {
            return {
              msgCount: picked.length,
              floorIds: picked.map((m) => m.id),
              totalFloors: lastId >= 0 ? lastId + 1 : picked.length,
              skippedGreeting,
              rawText: picked.map((m) => m.text).join('\n\n'),
              labeledText: picked.map((m) => formatEntry(m.id, m.role, m.text)).join('\n\n'),
            };
          }
        }
      }
    } catch {
      // fallback below
    }

    // 尝试 2：直接从 ctx.chat 末尾倒序扫描最新楼层
    try {
      if (ctxChat && ctxChat.length > 0) {
        const picked = [];
        for (let i = ctxChat.length - 1; i >= 0 && picked.length < wantDepth; i--) {
          if (shouldSkipZero && i === 0) {
            skippedGreeting = true;
            continue;
          }
          const m = ctxChat[i];
          if (!m || m.is_system || typeof m.mes !== 'string' || !m.mes.trim()) continue;
          const role = m.is_user ? 'user' : 'assistant';
          if (wantRole === 'assistant' && role !== 'assistant') continue;
          picked.unshift({ id: i, role, mes: m.mes });
        }
        if (picked.length > 0) {
          return {
            msgCount: picked.length,
            floorIds: picked.map((m) => m.id),
            totalFloors: ctxChat.length,
            skippedGreeting,
            rawText: picked.map((m) => m.mes).join('\n\n'),
            labeledText: picked.map((m) => formatEntry(m.id, m.role, m.mes)).join('\n\n'),
          };
        }
      }
    } catch {
      // ignore
    }
    return {
      msgCount: 0,
      floorIds: [],
      totalFloors: lastId >= 0 ? lastId + 1 : 0,
      skippedGreeting,
      rawText: '',
      labeledText: '',
    };
  }

  function getSTContext() {
    try {
      if (typeof SillyTavern !== 'undefined' && typeof SillyTavern.getContext === 'function') {
        return SillyTavern.getContext();
      }
    } catch {}
    try {
      if (topWin.SillyTavern && typeof topWin.SillyTavern.getContext === 'function') {
        return topWin.SillyTavern.getContext();
      }
    } catch {}
    return null;
  }

  // -------------------- 写入固定绿灯中转世界书 --------------------
  function buildRelayWorldbookEntries(items, outfitItems = [], contentMap = null) {
    const nowStr = new Date().toLocaleTimeString();
    const statusText = [
      `【同人图鉴·动态绿灯中转书 ${SCRIPT_VERSION}】由酒馆助手脚本自动维护。`,
      `环境：${isTauriTavern ? 'TT酒馆' : '标准酒馆'} | 词库：${records.length} 人 / ${workCatalog.length} 部作品 / ${outfits.length} 件服饰 | 最近同步：${nowStr}`,
      `当前生效绿灯角色（${items.length} 人）：${items.map((x) => x.name).join('、') || '无'}`,
      `当前生效服装区（${outfitItems.length} 件）：${outfitItems.map((x) => x.name).join('、') || '无'}`,
    ].join('\n');

    const entries = [
      {
        uid: 0,
        name: `【状态】动态绿灯中转（当前 ${items.length} 人）`,
        enabled: false,
        strategy: {
          type: 'selective',
          keys: ['__同人图鉴_状态说明_勿启__'],
          keys_secondary: { logic: 'and_any', keys: [] },
          scan_depth: 'same_as_global',
        },
        position: { type: 'before_character_definition', role: 'system', depth: 4, order: 100 },
        content: statusText,
        probability: 100,
        recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: null },
        effect: { sticky: null, cooldown: null, delay: null },
      },
    ];

    items.forEach((item, i) => {
      const rec = records[item.idx];
      if (!rec) return;
      const uid = i + 1;
      const greenKeys = item.pinned
        ? (Array.isArray(rec[1]) && rec[1].length > 0 ? rec[1] : [item.name])
        : item.matchedKeys;

      entries.push({
        uid,
        name: item.pinned ? `[手动] ${item.name}` : item.name,
        enabled: true,
        strategy: {
          type: 'selective',
          keys: greenKeys,
          keys_secondary: { logic: 'and_any', keys: [] },
          scan_depth: 'same_as_global',
        },
        position: { type: 'before_character_definition', role: 'system', depth: 4, order: 100 + uid },
        content: (contentMap && contentMap.get(item.idx)) || rec[3] || '',
        probability: 100,
        recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: null },
        effect: { sticky: null, cooldown: null, delay: null },
      });
    });

    (outfitItems || []).forEach((oItem, j) => {
      const oRec = outfits[oItem.idx];
      if (!oRec) return;
      const uid = items.length + j + 1;
      const greenKeys = oItem.pinned
        ? (Array.isArray(oRec[1]) && oRec[1].length > 0 ? oRec[1] : [oItem.name])
        : oItem.matchedKeys;
      entries.push({
        uid,
        name: oItem.pinned ? `[服饰·手动] ${oItem.name}` : `[服饰] ${oItem.name}`,
        enabled: true,
        strategy: {
          type: oItem.pinned ? 'constant' : 'selective',
          keys: greenKeys,
          keys_secondary: { logic: 'and_any', keys: [] },
          scan_depth: 'same_as_global',
        },
        position: { type: 'before_character_definition', role: 'system', depth: 4, order: 200 + uid },
        content: oRec[3],
        probability: 100,
        recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: null },
        effect: { sticky: null, cooldown: null, delay: null },
      });
    });

    return entries;
  }

  async function writeRelayWorldbook(entries) {
    if (typeof createOrReplaceWorldbook === 'function') {
      await createOrReplaceWorldbook(RELAY_BOOK_NAME, entries, { render: 'none' });
      return;
    }
    const existing = typeof getWorldbookNames === 'function' ? getWorldbookNames() : [];
    if (existing.includes(RELAY_BOOK_NAME) && typeof replaceWorldbook === 'function') {
      await replaceWorldbook(RELAY_BOOK_NAME, entries, { render: 'none' });
    } else if (typeof createWorldbook === 'function') {
      await createWorldbook(RELAY_BOOK_NAME, entries);
    } else {
      throw new Error('未检测到酒馆助手世界书 API');
    }
  }

  // -------------------- 自动同步智绘姬 (st-chatu8) 白名单 --------------------
  function findChatu8Config(ctx) {
    if (!ctx || !ctx.extensionSettings) return null;
    const ext = ctx.extensionSettings;
    for (const k of ['st-chatu8', 'chatu8', 'st_chatu8']) {
      if (ext[k] && typeof ext[k] === 'object' && (ext[k].worldBookConfig || ext[k].knowledgeBaseConfig)) {
        return { key: k, conf: ext[k] };
      }
    }
    for (const [k, v] of Object.entries(ext)) {
      if (!/chatu8/i.test(k)) continue;
      if (v && typeof v === 'object' && (v.worldBookConfig || v.knowledgeBaseConfig)) {
        const wbc = v.worldBookConfig;
        const kbc = v.knowledgeBaseConfig;
        if (
          (wbc && ('worldBookSelections' in wbc || 'worldEntrySelections' in wbc)) ||
          (kbc && ('worldBookSelections' in kbc || 'worldEntrySelections' in kbc))
        ) {
          return { key: k, conf: v };
        }
      }
    }
    return null;
  }

  function applySelectionContainer(container, bookName, activeUids, autoSelectBook, disabledUids = [0]) {
    if (!container || typeof container !== 'object') return false;
    if (autoSelectBook) {
      // 1) 同时写 savedSelections（st-chatu8 真正主数据源）与 worldBookSelections（生效表）
      for (const selKey of ['savedSelections', 'worldBookSelections']) {
        if (Array.isArray(container[selKey])) {
          if (!container[selKey].includes(bookName)) container[selKey].push(bookName);
        } else {
          if (!container[selKey] || typeof container[selKey] !== 'object') {
            container[selKey] = {};
          }
          container[selKey][bookName] = true;
        }
      }
    }
    const nextMap = {};
    for (const du of disabledUids) nextMap[String(du)] = false;
    for (const uid of activeUids) nextMap[String(uid)] = true;

    // 2) 同时写 savedEntrySelections（主数据源，防止 recalculateEffectiveWorldBooks 把我们的勾选覆盖掉）与 worldEntrySelections（生图实时读取表）
    for (const entKey of ['savedEntrySelections', 'worldEntrySelections']) {
      if (!container[entKey] || typeof container[entKey] !== 'object') {
        container[entKey] = {};
      }
      container[entKey][bookName] = { ...nextMap };
    }
    return true;
  }

  function syncChatu8Whitelist(entries) {
    const ctx = getSTContext();
    const found = findChatu8Config(ctx);
    if (!found) return '未检测到智绘姬配置（若已安装，请先打开一次智绘姬设置）';

    const activeUids = entries
      .filter((e) => e && e.enabled && !(e.name && e.name.includes('【状态】')))
      .map((e) => e.uid);
    const disabledUids = entries
      .filter((e) => e && (!e.enabled || (e.name && e.name.includes('【状态】'))))
      .map((e) => e.uid);
    const targets = [];
    if (found.conf.worldBookConfig) {
      applySelectionContainer(found.conf.worldBookConfig, RELAY_BOOK_NAME, activeUids, cfg.autoSelectBook, disabledUids);
      targets.push('世界书');
    }
    if (cfg.syncKnowledgeBase && found.conf.knowledgeBaseConfig) {
      applySelectionContainer(
        found.conf.knowledgeBaseConfig,
        RELAY_BOOK_NAME,
        activeUids,
        cfg.autoSelectBook && Boolean(found.conf.knowledgeBaseConfig.enabled),
        disabledUids,
      );
      targets.push('知识库');
    }
    try {
      if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
      else if (typeof builtin !== 'undefined' && typeof builtin.saveSettings === 'function') builtin.saveSettings();
    } catch {}
    return `已联动 [${found.key}]（${targets.join('+')} · 白名单 ${activeUids.length} 条）`;
  }

  // -------------------- Toast --------------------
  const TOAST_ID = `${SCRIPT_ID}_toast`;
  function showToast(text, isError = false) {
    if (!cfg.showToast && !isError) return;
    const el = topDoc.getElementById(TOAST_ID);
    if (!el) return;
    el.textContent = text;
    el.className = isError ? 'fg-toast err show' : 'fg-toast show';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 3800 : 2300);
  }

  // -------------------- 主同步流程 --------------------
  async function runSync(force = false, reason = '手动扫描') {
    if (syncing) {
      pendingResync = true;
      pendingReason = reason;
      if (force) pendingForce = true;
      return;
    }
    if (!cfg.enabled && !force) return;
    if (records.length === 0 && !force) {
      updatePanelUI();
      return;
    }

    syncing = true;
    const myChatEpoch = chatSessionEpoch;
    const t0 = Date.now();
    try {
      const merged = [];
      const seenIdx = new Set();

      for (const pid of cfg.pinnedIds) {
        const pIdx = idToIdx.get(pid);
        if (pIdx !== undefined && pIdx >= 0 && pIdx < records.length && !seenIdx.has(pIdx)) {
          const rec = records[pIdx];
          seenIdx.add(pIdx);
          merged.push({
            idx: pIdx,
            cid: pid,
            name: rec[0],
            matchedKeys: rec[1] || [rec[0]],
            wtag: recordWorkTag[pIdx] || '',
            volName: (packMeta && packMeta.volumes[rec[5] || 0]) || '',
            pinned: true,
          });
        }
      }

      let msgCount = 0;
      let floorIds = [];
      let skippedGreeting = false;
      let rawLen = 0;
      let cleanLen = 0;
      let preview = '';
      lastBlockedFloorHits = [];

      if (cfg.enabled) {
        const payload = await getRecentChatPayload(cfg.scanDepth, cfg.scanRole, cfg.skipGreeting !== false);
        msgCount = payload.msgCount;
        floorIds = Array.isArray(payload.floorIds) ? payload.floorIds : [];
        skippedGreeting = Boolean(payload.skippedGreeting);
        rawLen = payload.rawText.length;
        const scanTarget = cfg.cleanText ? cleanTavernText(payload.rawText) : payload.rawText;
        const fullLabeled = cfg.cleanText
          ? cleanTavernText(payload.labeledText || payload.rawText)
          : (payload.labeledText || payload.rawText);
        cleanLen = scanTarget.length;
        preview = fullLabeled;

        const autoHits = await scanTextForMatchesAsync(scanTarget);
        lastBlockedFloorHits = scanBlockedHitsInText(scanTarget);
        let autoCount = 0;
        for (const h of autoHits) {
          if (seenIdx.has(h.idx)) continue;
          if (autoCount >= cfg.maxEntries) break;
          seenIdx.add(h.idx);
          merged.push(h);
          autoCount++;
        }
      }

      const mergedOutfits = [];
      const seenOIdx = new Set();
      if (cfg.enableOutfits && outfits.length > 0) {
        for (const oid of (cfg.pinnedOutfitIds || [])) {
          const oIdx = outfitIdToIdx.get(oid);
          if (oIdx !== undefined && oIdx >= 0 && oIdx < outfits.length && !seenOIdx.has(oIdx)) {
            const o = outfits[oIdx];
            seenOIdx.add(oIdx);
            mergedOutfits.push({
              idx: oIdx,
              oid,
              name: o[0],
              matchedKeys: o[1] || [o[0]],
              wtag: o[5] || '',
              cat: o[6] || '专属服饰',
              workCn: o[7] || o[5] || '',
              pinned: true,
            });
          }
        }
        if (cfg.enabled && cfg.outfitAutoTrigger && preview) {
          const oHits = scanTextForOutfits(preview);
          let oAuto = 0;
          for (const oh of oHits) {
            if (seenOIdx.has(oh.idx)) continue;
            if (oAuto >= (cfg.maxOutfits || 6)) break;
            seenOIdx.add(oh.idx);
            mergedOutfits.push(oh);
            oAuto++;
          }
        }
      }

      const sigChars = merged.map((m) => `${m.idx}:${m.pinned ? 'P' : 'A'}:${m.matchedKeys.join(',')}`).join('|');
      const sigOutfits = mergedOutfits.map((m) => `O${m.idx}:${m.pinned ? 'P' : 'A'}`).join('|');
      const sig = `${sigChars}||${sigOutfits}`;
      if (isDestroyed || myChatEpoch !== chatSessionEpoch) return;
      lastMatched = merged;
      lastMatchedOutfits = mergedOutfits;
      const nowStr = new Date().toLocaleTimeString();

      if (!force && sig === lastSyncSig) {
        lastDiag = {
          ...lastDiag,
          trigger: reason,
          time: nowStr,
          costMs: Date.now() - t0,
          msgCount,
          floorIds,
          skippedGreeting,
          rawLen,
          cleanLen,
          preview,
          skippedNoChange: true,
        };
        updatePanelUI();
        return;
      }

      const contentMap = await fetchCharContentsByIndices(merged.map((m) => m.idx));
      if (isDestroyed || myChatEpoch !== chatSessionEpoch) return;
      const entries = buildRelayWorldbookEntries(merged, mergedOutfits, contentMap);
      if (isDestroyed || myChatEpoch !== chatSessionEpoch) return;
      await writeRelayWorldbook(entries);
      if (isDestroyed || myChatEpoch !== chatSessionEpoch) return;
      let realEntries = entries;
      try {
        if (typeof getWorldbook === 'function') {
          const fetched = await getWorldbook(RELAY_BOOK_NAME);
          if (Array.isArray(fetched) && fetched.length > 0) realEntries = fetched;
        }
      } catch {}
      if (isDestroyed || myChatEpoch !== chatSessionEpoch) return;
      const chatu8Msg = syncChatu8Whitelist(realEntries);
      const costMs = Date.now() - t0;

      lastSyncSig = sig;
      lastDiag = {
        trigger: reason,
        time: nowStr,
        costMs,
        msgCount,
        floorIds,
        skippedGreeting,
        rawLen,
        cleanLen,
        preview,
        worldbookStatus: `已写入 ${RELAY_BOOK_NAME}（${merged.length} 条绿灯）`,
        chatu8Status: chatu8Msg,
        skippedNoChange: false,
      };
      updatePanelUI();

      const floorLabel = formatFloorLabel(floorIds);
      const isQuietAuto = !force && (reason === '启动自动扫描' || reason === '切换聊天');
      if (merged.length > 0) {
        if (!isQuietAuto) {
          const names = merged.slice(0, 4).map((m) => m.name).join('、') + (merged.length > 4 ? ` 等${merged.length}人` : '');
          showToast(`🟢 ${floorLabel}命中（${costMs}ms）：${names}`);
        }
      } else if (force) {
        if (skippedGreeting && msgCount === 0) {
          showToast(`⚪ 已跳过第 0 楼开场白，等待 AI 新回复`);
        } else {
          showToast(`⚪ 已扫${floorLabel}（${costMs}ms），未命中角色`);
        }
      }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      lastDiag = { ...lastDiag, trigger: reason, time: new Date().toLocaleTimeString(), costMs: Date.now() - t0, worldbookStatus: `写入异常：${msg}` };
      updatePanelUI();
      showToast(`🔴 同步异常：${msg}`, true);
    } finally {
      syncing = false;
      if (pendingResync) {
        const nextReason = pendingReason;
        const nextForce = pendingForce;
        pendingResync = false;
        pendingForce = false;
        scheduleSync(150, nextReason, nextForce);
      }
    }
  }

  function scheduleSync(delay = 250, reason = '自动触发', force = false) {
    if (force) scheduledForce = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (isDestroyed) { scheduledForce = false; return; }
      const nextForce = scheduledForce;
      scheduledForce = false;
      runSync(nextForce, reason);
    }, delay);
  }

  // -------------------- 云端一键下载与检查更新（适配 DC 仅发 60KB 脚本） --------------------
  function buildCloudCandidateUrls(url, preferFresh = false) {
    const clean = String(url || '').trim();
    if (!clean) return [];
    const list = [];
    const mRaw = clean.match(/^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/(?:refs\/heads\/)?([^/]+)\/(.+)$/i);
    if (mRaw) {
      const [, owner, repo, branch, filePath] = mRaw;
      const cdn1 = `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`;
      const cdn2 = `https://fastly.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`;
      if (preferFresh) list.push(clean, cdn1, cdn2);
      else list.push(cdn1, cdn2, clean);
      return Array.from(new Set(list));
    }
    const mBlob = clean.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i);
    if (mBlob) {
      const [, owner, repo, branch, filePath] = mBlob;
      const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
      const cdn1 = `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`;
      const cdn2 = `https://fastly.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`;
      if (preferFresh) list.push(raw, cdn1, cdn2);
      else list.push(cdn1, cdn2, raw);
      return Array.from(new Set(list));
    }
    list.push(clean);
    return list;
  }

  function resolveRelativeUrl(baseUrl, relOrAbs) {
    try {
      return new URL(String(relOrAbs || '').trim(), String(baseUrl || '').split('?')[0]).href;
    } catch {
      if (/^https?:\/\//i.test(relOrAbs)) return relOrAbs;
      return String(baseUrl || '').split('?')[0].replace(/[^/]+$/, '') + String(relOrAbs || '').replace(/^\.?\//, '');
    }
  }

  async function fetchWithTimeout(url, opts = {}, timeoutMs = 10000) {
    if (typeof AbortController === 'undefined' || !timeoutMs) return fetch(url, opts);
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs);
    try {
      return await fetch(url, { ...opts, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchWithFallback(url, onProgress, directOnly = false) {
    const candidates = directOnly ? [String(url || '').trim()].filter(Boolean) : buildCloudCandidateUrls(url);
    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      const target = candidates[i];
      try {
        const res = await fetchWithTimeout(target, { cache: 'no-cache' }, 30000);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const total = Number(res.headers.get('content-length')) || 0;
        if (res.body && typeof res.body.getReader === 'function' && onProgress) {
          const reader = res.body.getReader();
          const chunks = [];
          let loaded = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            loaded += value.byteLength;
            onProgress(loaded, total);
          }
          const merged = new Uint8Array(loaded);
          let off = 0;
          for (const ch of chunks) { merged.set(ch, off); off += ch.byteLength; }
          return { bytes: merged, usedUrl: target };
        }
        const buf = await res.arrayBuffer();
        return { bytes: new Uint8Array(buf), usedUrl: target };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('所有下载线路均失败，请检查网络或云端链接');
  }

  async function fetchAndDecodeJsonCandidates(url, onProgress, onStatus, directOnly = false) {
    const candidates = directOnly ? [String(url || '').trim()].filter(Boolean) : buildCloudCandidateUrls(url);
    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      try {
        const res = await fetchWithFallback(candidates[i], onProgress, true);
        const decoded = await decodeJsonBytes(res.bytes, onStatus);
        return { decoded, usedUrl: res.usedUrl };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('所有下载线路均返回无效数据');
  }

  async function decodeJsonBytes(bytes, onStatus) {
    let jsonText = '';
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('当前浏览器不支持自动解压 .gz，请改用未压缩 .json 链接或升级浏览器');
      }
      if (onStatus) onStatus('正在解压 Gzip 数据包...');
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      jsonText = await new Response(stream).text();
    } else {
      jsonText = new TextDecoder('utf-8').decode(bytes);
    }
    return JSON.parse(jsonText);
  }

  function downloadCloudPack(manifestUrl, onStatus) { return withImportLock(async () => {
    const mUrl = String(manifestUrl || '').trim();
    if (!mUrl) throw new Error('请先填写云端 manifest.json 地址');

    onStatus('正在检查云端版本清单...');
    const manifestCandidates = buildCloudCandidateUrls(mUrl, true);
    let manifest = null;
    let parsed = null;
    let normalized = null;
    let downloadedPatches = [];
    let lastCloudErr = null;
    for (let mi = 0; mi < manifestCandidates.length; mi++) {
      const candManifestUrl = manifestCandidates[mi];
      try {
        const isRawUrl = /^https?:\/\/raw\.githubusercontent\.com\//i.test(candManifestUrl);
        const fetchManifestUrl = isRawUrl
          ? `${candManifestUrl}${candManifestUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`
          : candManifestUrl;
        const mr = await fetchWithTimeout(fetchManifestUrl, { cache: 'no-store' }, 8000);
        if (!mr.ok) throw new Error(`HTTP ${mr.status}`);
        const mBytes = new Uint8Array(await mr.arrayBuffer());
        const mObj = await decodeJsonBytes(mBytes);
        if (!mObj || !mObj.packFile) throw new Error('云端 manifest.json 缺少 packFile 字段');
        const packUrl = resolveRelativeUrl(candManifestUrl.split('?')[0], mObj.packFile);
        const verText = mObj.version || mObj.updatedAt || '最新版';
        onStatus(`发现云端版本 ${verText}（${(mObj.count || 0).toLocaleString()} 人），开始下载...`);
        const { decoded: pDec } = await fetchAndDecodeJsonCandidates(packUrl, (loaded, total) => {
          const mb = (loaded / (1024 * 1024)).toFixed(2);
          const tot = total || mObj.packSizeBytes || 0;
          if (tot > 0) {
            const pct = Math.min(100, Math.round((loaded / tot) * 100));
            onStatus(`正在下载资料库：${mb} / ${(tot / (1024 * 1024)).toFixed(2)} MB (${pct}%)`);
          } else {
            onStatus(`正在下载资料库：${mb} MB...`);
          }
        }, onStatus, false);
        const pNorm = normalizeImportedRecords(pDec, '云端全库');
        if (pNorm.records.length === 0) throw new Error('云端数据包有效角色为 0');
        const emptyIdx = pNorm.records.findIndex((r) => !Array.isArray(r) || typeof r[3] !== 'string' || !r[3].trim());
        if (emptyIdx >= 0) throw new Error(`云端数据包存在空正文记录（第 ${emptyIdx + 1} 条）`);
        if (Number.isFinite(Number(mObj.count)) && Number(mObj.count) > 0 && pNorm.records.length !== Number(mObj.count)) {
          throw new Error(`数据包数量(${pNorm.records.length})与清单声明(${mObj.count})不一致`);
        }
        if (mObj.version && pDec && pDec.version && String(mObj.version) !== String(pDec.version)) {
          throw new Error(`数据包版本(${pDec.version})与清单声明(${mObj.version})不一致`);
        }
        const candPatches = [];
        if (Array.isArray(mObj.patches) && mObj.patches.length > 0) {
          for (let i = 0; i < mObj.patches.length; i++) {
            const pf = mObj.patches[i];
            if (!pf) continue;
            onStatus(`正在预下载云端增量补丁 (${i + 1}/${mObj.patches.length})...`);
            const patchRaw = typeof pf === 'string' ? pf : pf.file;
            const patchIsAbs = /^https?:\/\//i.test(String(patchRaw || '').trim());
            const patchUrl = resolveRelativeUrl(candManifestUrl, patchRaw);
            const { decoded: pJson } = await fetchAndDecodeJsonCandidates(patchUrl, undefined, undefined, !patchIsAbs);
            const patchNorm = normalizeImportedRecords(pJson, `补丁${i + 1}`);
            const pEmptyIdx = patchNorm.records.findIndex((r) => !Array.isArray(r) || typeof r[3] !== 'string' || !r[3].trim());
            if (pEmptyIdx >= 0) throw new Error(`云端补丁 ${i + 1} 存在空正文记录（第 ${pEmptyIdx + 1} 条）`);
            candPatches.push(patchNorm);
          }
        }
        manifest = mObj;
        parsed = pDec;
        normalized = pNorm;
        downloadedPatches = candPatches;
        break;
      } catch (e) {
        lastCloudErr = e;
      }
    }
    if (!manifest || !parsed || !normalized) {
      throw lastCloudErr || new Error('所有云端清单与数据包线路均失败');
    }

    if (isDestroyed) throw new Error('实例已销毁，已中止云端更新');
    const prevSnap = baseRecordCount > 0 ? await getFullPackSnapshotAsync() : null;
    if (isDestroyed) throw new Error('实例已销毁，已中止云端更新');
    let pack = {
      schemaVersion: PACK_SCHEMA_VERSION,
      idRule: 'ctag::name',
      version: manifest.version || parsed.version || `cloud-${new Date().toISOString().slice(0, 10)}`,
      updatedAt: manifest.updatedAt || new Date().toISOString().slice(0, 10),
      count: normalized.records.length,
      volumes: normalized.volumes,
      workMeta: normalized.workMeta || {},
      workTaxonomy: normalized.workTaxonomy || {},
      records: normalized.records,
      outfits: Array.isArray(parsed && parsed.outfits) ? parsed.outfits : [],
    };
    const cloudTargetVersion = pack.version;
    let patchAdded = 0;
    for (let i = 0; i < downloadedPatches.length; i++) {
      const res = mergePackRecords(downloadedPatches[i], true, null, pack);
      pack = res.mergedPack;
      pack.version = cloudTargetVersion;
      patchAdded += res.added;
    }
    onStatus(`正在原子写入全新云端词库（${pack.count.toLocaleString()} 人）...`);
    await savePackToDB(pack);
    if (prevSnap) {
      try { await saveBackupToDB(prevSnap); } catch { hasBackup = false; }
    }
    buildIndex(pack);

    const prunedCnt = pruneStaleUserCfgIds();
    const wmCnt = Object.keys(packWorkMeta || {}).length;
    const msg = `☁️ 云端全量换新完成：${records.length.toLocaleString()} 人 / ${workCatalog.length.toLocaleString()} 部作品（官译 ${wmCnt.toLocaleString()} 条${patchAdded > 0 ? `，补丁+${patchAdded}` : ''}${prunedCnt > 0 ? `，已清理 ${prunedCnt} 条失效配置ID` : ''}）`;
    onStatus(msg);
    showToast(`🟢 ${msg}`);
    await runSync(true, '云端全量更新');
    return manifest;
  }); }

  // -------------------- 文件导入 / 增量合并 / 导出 --------------------
  async function readJsonFromFile(file, onStatus) {
    onStatus('正在读取文件...');
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let jsonText = '';
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('当前环境不支持自动解压 .gz，请先解压为 .json');
      }
      onStatus('正在解压 Gzip...');
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      jsonText = await new Response(stream).text();
    } else {
      jsonText = new TextDecoder('utf-8').decode(bytes);
    }
    return JSON.parse(jsonText);
  }

  function getCurrentPackSnapshot() {
    const baseRecs = records.slice(0, baseRecordCount);
    return {
      schemaVersion: PACK_SCHEMA_VERSION,
      idRule: 'ctag::name',
      version: (packMeta && packMeta.version) || `snap-${new Date().toISOString().slice(0, 10)}`,
      updatedAt: new Date().toISOString().slice(0, 10),
      count: baseRecs.length,
      volumes: (packMeta && packMeta.volumes) || [],
      workMeta: { ...(basePackWorkMeta || {}) },
      workTaxonomy: { ...(basePackWorkTaxonomy || {}) },
      records: baseRecs,
      outfits,
    };
  }

  async function getFullPackSnapshotAsync() {
    const fullRecs = await hydrateFullRecordsForExport();
    return { ...getCurrentPackSnapshot(), records: fullRecs, hotSplit: false };
  }

  function importFullPack(file, onStatus) { return withImportLock(async () => {
    const parsed = await readJsonFromFile(file, onStatus);
    const normalized = normalizeImportedRecords(parsed, file.name.replace(/\.json(\.gz)?$/i, ''));
    if (normalized.records.length === 0) {
      throw new Error('导入文件有效角色为 0（已拒绝空包覆盖本地旧库）');
    }
    const emptyImpIdx = normalized.records.findIndex((r) => !Array.isArray(r) || typeof r[3] !== 'string' || !r[3].trim());
    if (emptyImpIdx >= 0) {
      throw new Error(`导入文件存在空正文记录（第 ${emptyImpIdx + 1} 条，已拒绝覆盖）`);
    }
    const prevSnap = baseRecordCount > 0 ? await getFullPackSnapshotAsync() : null;
    const pack = {
      schemaVersion: PACK_SCHEMA_VERSION,
      idRule: 'ctag::name',
      version: parsed.version || `import-${new Date().toISOString().slice(0, 10)}`,
      updatedAt: new Date().toISOString().slice(0, 10),
      count: normalized.records.length,
      volumes: normalized.volumes,
      workMeta: (parsed && parsed.workMeta && typeof parsed.workMeta === 'object') ? parsed.workMeta : {},
      workTaxonomy: (parsed && parsed.workTaxonomy && typeof parsed.workTaxonomy === 'object') ? parsed.workTaxonomy : {},
      records: normalized.records,
      outfits: Array.isArray(parsed && parsed.outfits) ? parsed.outfits : [],
    };
    onStatus(`正在写入 IndexedDB（${pack.count.toLocaleString()} 人）...`);
    await savePackToDB(pack);
    let backupSaved = false;
    if (prevSnap) {
      try { await saveBackupToDB(prevSnap); backupSaved = true; } catch { hasBackup = false; }
    }
    buildIndex(pack);
    const wmCnt = Object.keys(packWorkMeta || {}).length;
    const snapNote = prevSnap ? (backupSaved ? '，已留存回滚快照' : '，⚠️回滚快照写入失败') : '';
    onStatus(`导入完成：${records.length.toLocaleString()} 人 / ${workCatalog.length.toLocaleString()} 部作品（官译与年份表 ${wmCnt.toLocaleString()} 条${snapNote}）`);
    await runSync(true, '覆盖导入全库');
  }); }

  function importMergePack(file, overwriteExisting, onStatus) { return withImportLock(async () => {
    const parsed = await readJsonFromFile(file, onStatus);
    const normalized = normalizeImportedRecords(parsed, file.name.replace(/\.json(\.gz)?$/i, ''));
    onStatus('正在回填本地分片正文以防合并丢失...');
    const prevSnap = baseRecordCount > 0 ? await getFullPackSnapshotAsync() : null;
    const hydratedBeforeMerge = prevSnap ? prevSnap.records : [];
    onStatus(`正在按稳定主键(ctag::name)去重合并...`);
    const { mergedPack, added, updated, skipped, rejected, riskyOneChar } = mergePackRecords(normalized, overwriteExisting, hydratedBeforeMerge);
    await savePackToDB(mergedPack);
    if (prevSnap) {
      try { await saveBackupToDB(prevSnap); } catch { hasBackup = false; }
    }
    buildIndex(mergedPack);
    const riskNote = riskyOneChar > 0 ? ` · ⚠️含${riskyOneChar}条单字裸词` : '';
    const msg = `合并完成：新增 ${added} · 更新 ${updated} · 跳过重复 ${skipped} · 拦截无效 ${rejected}${riskNote}（总计 ${records.length.toLocaleString()} 人）`;
    onStatus(msg);
    showToast(`🟢 ${msg}`);
    await runSync(true, '增量合并扩展');
  }); }

  function rollbackLastImport(onStatus) { return withImportLock(async () => {
    const snap = await loadBackupFromDB();
    if (!snap || !Array.isArray(snap.records) || snap.records.length === 0) {
      throw new Error('当前没有可撤销的备份快照');
    }
    await savePackToDB(snap);
    buildIndex(snap);
    const msg = `已回滚到上次快照：${records.length.toLocaleString()} 人 / ${workCatalog.length.toLocaleString()} 部作品`;
    onStatus(msg);
    showToast(`↩️ ${msg}`);
    await runSync(true, '回滚词库快照');
  }); }

  async function exportCurrentPack() {
    if (baseRecordCount === 0) {
      showToast('当前本地底库为空，无法导出', true);
      return;
    }
    const fullRecs = await hydrateFullRecordsForExport();
    const pack = { ...getCurrentPackSnapshot(), count: fullRecs.length, records: fullRecs, hotSplit: false };
    const blob = new Blob([JSON.stringify(pack)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = topDoc.createElement('a');
    a.href = url;
    a.download = `同人图鉴_${fullRecs.length}人全库备份.json`;
    topDoc.body.appendChild(a);
    a.click();
    setTimeout(() => {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1000);
  }

  // -------------------- 现代扁平双主题 UI + 三态悬浮入口 + 魔棒菜单入口 --------------------
  const STYLE_ID = `${SCRIPT_ID}_style`;
  const BACKDROP_ID = `${SCRIPT_ID}_backdrop`;
  const MODAL_ID = `${SCRIPT_ID}_modal`;
  const FLOAT_ID = `${SCRIPT_ID}_float`;
  const MENU_ITEM_ID = `${SCRIPT_ID}_ext_menu`;


  // -------------------- 可扩展皮肤注册表（将来心情好可随时新增皮肤） --------------------
  const SKIN_REGISTRY = [
    { id: 'prichan-subtle', label: '暖白炭黑', fullName: '✦ 暖白炭黑 · 极简（暖象牙白 / 哑光炭黑）' },
    { id: 'prichan-live',   label: '桃金晴空', fullName: '★ 桃金晴空 · 撞色（桃红 × 柠檬金 × 晴空青）' },
  ];

  const UI_ICONS = {
    star: '<svg class="fg-star-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6L12 2z"/></svg>',
    sparkleBg: '<svg class="fg-hd-sparkle" viewBox="0 0 120 120" fill="currentColor" aria-hidden="true"><path d="M72 8l8 24 24 8-24 8-8 24-8-24-24-8 24-8 8-24zM28 68l4 12 12 4-12 4-4 12-4-12-12-4 12-4 4-12z"/></svg>',
    status: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/></svg>',
    works: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
    outfits: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7l7 4.2a2 2 0 0 1-1.03 3.72H5.03A2 2 0 0 1 4 11.2L11 7V5.73A2 2 0 0 1 12 2z"/><path d="M7 15v5h10v-5"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  };

  function getSkinObj(skinId) {
    return SKIN_REGISTRY.find((s) => s.id === skinId) || SKIN_REGISTRY[0];
  }

  function injectStyles() {
    const old = topDoc.getElementById(STYLE_ID);
    if (old && old.parentNode) old.parentNode.removeChild(old);
    const style = topDoc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${FLOAT_ID} {
        position: fixed;
        right: calc(0px + max(env(safe-area-inset-right, 0px), var(--tt-inset-right, 0px)));
        z-index: 2147482900 !important;
        pointer-events: auto !important;
        border: none;
        cursor: pointer;
        user-select: none;
        touch-action: none;
        transition: transform 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif;
        font-variant-numeric: tabular-nums;
      }
      #${FLOAT_ID}.mode-edge {
        width: 22px;
        height: 54px;
        padding: 0;
        border-radius: 10px 0 0 10px;
        background: #ff2e88;
        box-shadow: -3px 3px 12px rgba(255, 46, 136, 0.32);
        font-size: 11px;
        font-weight: 800;
        color: #ffffff;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      #${FLOAT_ID}.mode-edge.skin-subtle {
        background: #111318;
        border-left: 2px solid #ff2e88;
        box-shadow: -2px 2px 10px rgba(0, 0, 0, 0.25);
      }
      #${FLOAT_ID}.mode-edge.idle {
        background: #64748b;
        box-shadow: -2px 2px 6px rgba(15, 23, 42, 0.14);
      }
      #${FLOAT_ID}.mode-pill {
        right: calc(12px + max(env(safe-area-inset-right, 0px), var(--tt-inset-right, 0px)));
        padding: 7px 14px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 700;
        display: flex;
        align-items: center;
        gap: 6px;
        background: #ffffff;
        color: #111827;
        border: 1.5px solid #111827;
        box-shadow: 0 4px 0 rgba(17, 24, 39, 0.12);
      }
      #${FLOAT_ID}.mode-pill.dark {
        background: #12141c;
        color: #f9fafb;
        border-color: #374151;
      }
      #${FLOAT_ID}.mode-hidden { display: none !important; }

      #${TOAST_ID} {
        position: fixed;
        left: 50%;
        top: calc(16px + max(env(safe-area-inset-top, 0px), var(--tt-inset-top, 0px)));
        transform: translateX(-50%) translateY(-12px);
        z-index: 2147483100;
        background: #0f1117;
        color: #ffffff;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 999px;
        padding: 8px 18px;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.01em;
        max-width: 90vw;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 14px 32px rgba(0, 0, 0, 0.30);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.18s ease, transform 0.18s ease;
      }
      #${TOAST_ID}.err { background: #dc2626; border-color: #f87171; }
      #${TOAST_ID}.show { opacity: 1; transform: translateX(-50%) translateY(0); }

      #${BACKDROP_ID} {
        position: fixed !important;
        top: 0 !important;
        left: 0 !important;
        right: 0 !important;
        bottom: 0 !important;
        width: 100vw !important;
        height: 100vh;
        height: 100dvh !important;
        margin: 0 !important;
        transform: none !important;
        zoom: 1 !important;
        z-index: 2147483000 !important;
        background: rgba(8, 10, 16, 0.62) !important;
        display: none !important;
        align-items: flex-start !important;
        justify-content: center !important;
        padding:
          calc(26px + max(env(safe-area-inset-top, 0px), var(--tt-inset-top, 0px)))
          calc(10px + max(env(safe-area-inset-right, 0px), var(--tt-inset-right, 0px)))
          calc(18px + max(env(safe-area-inset-bottom, 0px), var(--tt-inset-bottom, 0px), var(--tt-ime-bottom, 0px)))
          calc(10px + max(env(safe-area-inset-left, 0px), var(--tt-inset-left, 0px))) !important;
        box-sizing: border-box !important;
        overflow: hidden !important;
        overscroll-behavior: contain !important;
      }
      #${BACKDROP_ID}.open { display: flex !important; }

      /* ================================================================
         SKIN 1: prichan-subtle（私货画报 · 极简美术馆风 — 暖白 / 哑光炭黑）
         ================================================================ */
      #${MODAL_ID} {
        --fg-bg: #f7f6f2;
        --fg-card: #ffffff;
        --fg-card-soft: #f1efe9;
        --fg-border: #e5e2d9;
        --fg-text: #141413;
        --fg-muted: #716f68;
        --fg-brand: #141413;
        --fg-brand-tx: #ffffff;
        --fg-pop: #e11d74;
        --fg-pop-2: #0ea5e9;
        --fg-pop-3: #f59e0b;
        --fg-green-bg: #ecfdf5;
        --fg-green-bd: #a7f3d0;
        --fg-green-tx: #047857;
        --fg-pin-bg: #fff1f7;
        --fg-pin-bd: #fbcfe8;
        --fg-pin-tx: #be185d;
        --fg-input: #ffffff;
        --fg-hd-bg: #ffffff;
        --fg-hd-tx: #141413;
        --fg-hd-sub: #716f68;
        --fg-stripe: linear-gradient(90deg, #ff2e88 0%, #ffd43b 50%, #0ea5e9 100%);
        --fg-coord-bar: #141413;
        --fg-pattern: none;

        width: 100% !important;
        max-width: min(94vw, 880px) !important;
        height: min(calc(var(--fg-vh, 820px) - 48px), 880px) !important;
        max-height: calc(100% - 4px) !important;
        min-height: 0 !important;
        margin: 0 auto !important;
        background: var(--fg-bg) !important;
        color: var(--fg-text) !important;
        border: 1px solid var(--fg-border) !important;
        border-radius: 18px !important;
        display: flex !important;
        flex-direction: column !important;
        overflow: hidden !important;
        box-sizing: border-box !important;
        position: relative !important;
        pointer-events: auto !important;
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif;
        font-variant-numeric: tabular-nums;
        font-size: 13px;
        line-height: 1.5;
        box-shadow: 0 10px 28px rgba(10, 12, 18, 0.18); isolation: isolate; contain: layout style paint; transform: translateZ(0);
      }
      #${MODAL_ID}::before {
        content: "";
        display: block;
        height: 3px;
        width: 100%;
        flex: 0 0 3px;
        background: var(--fg-stripe);
      }
      #${MODAL_ID}.dark {
        --fg-bg: #0b0c10;
        --fg-card: #13151c;
        --fg-card-soft: #1a1d27;
        --fg-border: #252938;
        --fg-text: #f4f4f6;
        --fg-muted: #8b90a0;
        --fg-brand: #f4f4f6;
        --fg-brand-tx: #0b0c10;
        --fg-green-bg: rgba(16, 185, 129, 0.14);
        --fg-green-bd: rgba(52, 211, 153, 0.36);
        --fg-green-tx: #6ee7b7;
        --fg-pin-bg: rgba(255, 46, 136, 0.14);
        --fg-pin-bd: rgba(255, 102, 168, 0.42);
        --fg-pin-tx: #f9a8d4;
        --fg-input: #0e1016;
        --fg-hd-bg: #11131a;
        --fg-hd-tx: #f8fafc;
        --fg-hd-sub: #8b90a0;
        --fg-coord-bar: linear-gradient(180deg, #ff2e88 0%, #ffd43b 50%, #0ea5e9 100%);
      }

      /* ================================================================
         SKIN 2: prichan-live（闪耀频道 · 日式流行平面海报风 — 纯白撞色 / 午夜演播厅）
         ================================================================ */
      #${MODAL_ID}[data-skin="prichan-live"] {
        --fg-bg: #ffffff;
        --fg-card: #ffffff;
        --fg-card-soft: #fdf7fa;
        --fg-border: #f0dce8;
        --fg-text: #18101c;
        --fg-muted: #7a5c72;
        --fg-brand: #ff2e88;
        --fg-brand-tx: #ffffff;
        --fg-green-bg: #ecfeff;
        --fg-green-bd: #67e8f9;
        --fg-green-tx: #0e7490;
        --fg-pin-bg: #fff0f7;
        --fg-pin-bd: #ff2e88;
        --fg-pin-tx: #d61f69;
        --fg-input: #ffffff;
        --fg-hd-bg: linear-gradient(135deg, #fff5fa 0%, #fffdf4 52%, #f0f9ff 100%);
        --fg-hd-tx: #1f1426;
        --fg-hd-sub: #7a5c72;
        --fg-stripe: linear-gradient(90deg, #ff2e88 0%, #ff2e88 38%, #ffd43b 38%, #ffd43b 66%, #0ea5e9 66%, #0ea5e9 100%);
        --fg-coord-bar: linear-gradient(180deg, #ff2e88 0%, #ffd43b 52%, #0ea5e9 100%);
        --fg-pattern: radial-gradient(rgba(255, 46, 136, 0.055) 1px, transparent 1px);
        border: 1.5px solid #eccde0 !important;
        box-shadow: 0 8px 24px rgba(190, 24, 93, 0.12);
      }
      #${MODAL_ID}[data-skin="prichan-live"].dark {
        --fg-bg: #090a12;
        --fg-card: #121422;
        --fg-card-soft: #181b2e;
        --fg-border: #2a2545;
        --fg-text: #f8fafc;
        --fg-muted: #9b97b8;
        --fg-brand: #ff2e88;
        --fg-brand-tx: #ffffff;
        --fg-green-bg: rgba(14, 165, 233, 0.16);
        --fg-green-bd: rgba(56, 189, 248, 0.45);
        --fg-green-tx: #7dd3fc;
        --fg-pin-bg: rgba(255, 46, 136, 0.16);
        --fg-pin-bd: rgba(255, 46, 136, 0.58);
        --fg-pin-tx: #ff8ec0;
        --fg-input: #0c0e18;
        --fg-hd-bg: #0e101c;
        --fg-hd-tx: #ffffff;
        --fg-hd-sub: #a5a2c4;
        --fg-pattern: radial-gradient(rgba(255, 255, 255, 0.045) 1px, transparent 1px);
        border: 1.5px solid #352b58 !important;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 46, 136, 0.18);
      }

      /* 海报级顶栏：大气留白 + 几何星芒水印 + 英文微标 */
      #${MODAL_ID} .fg-hd {
        flex: 0 0 auto !important;
        padding: 16px 18px 0 !important;
        background: var(--fg-hd-bg) !important;
        color: var(--fg-hd-tx) !important;
        border-bottom: 1px solid var(--fg-border) !important;
        display: flex !important;
        flex-direction: column !important;
        gap: 12px !important;
        position: relative;
        overflow: hidden;
      }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-hd::after {
        content: "";
        position: absolute;
        right: -24px;
        top: -28px;
        width: 170px;
        height: 170px;
        border-radius: 50%;
        background: radial-gradient(circle, rgba(255, 46, 136, 0.34) 0%, rgba(14, 165, 233, 0.14) 55%, transparent 72%);
        pointer-events: none;
      }
      #${MODAL_ID} .fg-hd-sparkle {
        display: none;
        position: absolute;
        right: 14px;
        top: 6px;
        width: 78px;
        height: 78px;
        color: #ffd43b;
        opacity: 0.18;
        pointer-events: none;
      }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-hd-sparkle { display: block; }
      #${MODAL_ID} .fg-hd-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        position: relative;
        z-index: 1;
      }
      #${MODAL_ID} .fg-brand-wrap {
        display: flex;
        align-items: center;
        gap: 9px;
        min-width: 0;
      }
      #${MODAL_ID} .fg-brand-mark {
        width: 30px;
        height: 30px;
        border-radius: 9px;
        background: var(--fg-card-soft);
        border: 1px solid var(--fg-border);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        color: #ff2e88;
      }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-brand-mark {
        background: linear-gradient(135deg, #ff2e88 0%, #ff70a6 100%);
        border-color: transparent;
        color: #ffd43b;
        box-shadow: 0 4px 12px rgba(255, 46, 136, 0.38);
      }
      #${MODAL_ID} .fg-star-icon { width: 16px; height: 16px; }
      #${MODAL_ID} .fg-title-stack {
        display: flex;
        flex-direction: column;
        min-width: 0;
        line-height: 1.15;
      }
      #${MODAL_ID} .fg-title {
        font-weight: 800;
        font-size: 16px;
        letter-spacing: -0.02em;
        color: var(--fg-hd-tx);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #${MODAL_ID} .fg-subtitle {
        font-size: 9.5px;
        font-weight: 700;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--fg-hd-sub);
        margin-top: 2px;
        display: flex;
        align-items: center;
        white-space: nowrap;
        gap: 6px;
      }
      #${MODAL_ID} .fg-onair-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #10b981;
        display: inline-block;
      }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-onair-dot {
        background: #ffd43b;
        box-shadow: 0 0 8px #ffd43b;
      }
      #${MODAL_ID} .fg-hd-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      #${MODAL_ID} .fg-skin-toggle {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border-radius: 999px;
        padding: 5px 11px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        border: 1px solid var(--fg-border);
        background: var(--fg-card-soft);
        color: var(--fg-text);
        white-space: nowrap;
        transition: transform 0.12s ease, background 0.14s ease;
      }
      #${MODAL_ID} .fg-skin-toggle:active { transform: scale(0.95); }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-skin-toggle {
        background: #fffbeb;
        color: #b45309;
        border-color: #fcd34d;
      }
      #${MODAL_ID}[data-skin="prichan-live"].dark .fg-skin-toggle {
        background: rgba(255, 255, 255, 0.12);
        color: #ffd43b;
        border-color: rgba(255, 212, 59, 0.45);
      }
      #${MODAL_ID} .fg-close {
        background: transparent;
        border: 1px solid var(--fg-border);
        color: var(--fg-hd-sub);
        width: 28px;
        height: 28px;
        border-radius: 999px;
        font-size: 16px;
        line-height: 1;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: background 0.14s ease, color 0.14s ease;
      }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-close {
        border-color: #ebd0e2;
        color: #7a5c72;
      }
      #${MODAL_ID}[data-skin="prichan-live"].dark .fg-close {
        border-color: rgba(255, 255, 255, 0.22);
        color: #ffffff;
      }
      #${MODAL_ID} .fg-close:hover { background: rgba(128, 128, 128, 0.18); }

      /* 海报下划线式 4 栏导航（更通透、高级，告别厚重灰盒） */
      #${MODAL_ID} .fg-tabs {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 2px;
        position: relative;
        z-index: 1;
      }
      #${MODAL_ID} .fg-tab {
        border: none;
        border-bottom: 2.5px solid transparent;
        background: transparent;
        color: var(--fg-hd-sub);
        font-size: 12px;
        font-weight: 600;
        padding: 8px 4px 10px;
        border-radius: 0;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        transition: color 0.15s ease, border-color 0.15s ease;
      }
      #${MODAL_ID} .fg-tab:hover { color: var(--fg-hd-tx); }
      #${MODAL_ID} .fg-tab svg { width: 14px; height: 14px; flex-shrink: 0; }
      #${MODAL_ID} .fg-tab.active {
        color: var(--fg-hd-tx);
        font-weight: 800;
        border-bottom-color: #ff2e88;
      }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-tab.active {
        color: #e11d74;
        border-bottom-color: #e11d74;
      }
      #${MODAL_ID}[data-skin="prichan-live"].dark .fg-tab.active {
        color: #ffd43b;
        border-bottom-color: #ffd43b;
      }

      /* 主画布区（海报风自带微弱网点底纹） */
      #${MODAL_ID} .fg-body {
        flex: 1 1 0% !important;
        min-height: 0 !important;
        padding: 14px 16px 20px !important;
        background: var(--fg-bg);
        will-change: scroll-position;
        transform: translateZ(0);
        overflow-y: auto !important;
        overflow-x: hidden !important;
        -webkit-overflow-scrolling: touch !important;
        touch-action: pan-y !important;
        overscroll-behavior: contain !important;
        display: flex !important;
        flex-direction: column !important;
        gap: 12px !important;
        scrollbar-width: thin;
        scrollbar-color: var(--fg-border) transparent;
      }
      #${MODAL_ID} .fg-pane { display: none; flex-direction: column; gap: 12px; }
      #${MODAL_ID} .fg-pane.active { display: flex; }

      /* 杂志编号级 Bento 仪表条 */
      #${MODAL_ID} .fg-kpi-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 10px;
      }
      #${MODAL_ID} .fg-kpi {
        background: var(--fg-card);
        border: 1px solid var(--fg-border);
        border-radius: 12px;
        padding: 11px 13px;
        display: flex;
        flex-direction: column;
        gap: 3px;
        position: relative;
        overflow: hidden;
        cursor: pointer;
        text-align: left;
        transition: border-color 0.14s ease, transform 0.12s ease;
      }
      #${MODAL_ID} .fg-kpi:hover { border-color: #ff2e88; }
      #${MODAL_ID} .fg-kpi:active { transform: scale(0.98); }
      #${MODAL_ID} .fg-skin-toggle.paused { opacity: 0.65; }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-kpi:nth-child(1) { border-top: 3px solid #ff2e88; }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-kpi:nth-child(2) { border-top: 3px solid #ffd43b; }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-kpi:nth-child(3) { border-top: 3px solid #0ea5e9; }
      #${MODAL_ID} .fg-kpi-label {
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--fg-muted);
      }
      #${MODAL_ID} .fg-kpi-val {
        font-size: 21px;
        font-weight: 900;
        letter-spacing: -0.03em;
        line-height: 1.15;
        color: var(--fg-text);
      }

      #${MODAL_ID} .fg-card {
        background: var(--fg-card);
        border: 1px solid var(--fg-border);
        border-radius: 14px;
        padding: 14px 16px;
      }
      #${MODAL_ID} .fg-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 9px;
      }
      #${MODAL_ID} .fg-row:last-child { margin-bottom: 0; }



      #${MODAL_ID} .fg-cat-btn.sel {
        background: var(--fg-brand) !important;
        color: var(--fg-brand-tx) !important;
        border-color: var(--fg-brand) !important;
      }
      #${MODAL_ID} .fg-cat-btn.sel .fg-cat-ct {
        color: var(--fg-brand-tx) !important;
        opacity: 0.85;
      }

      /* 舒展去边框分割线列表 + 吸底紧凑分页栏 */
      #${MODAL_ID} .fg-work-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 9px;
      }
      @media (max-width: 520px) {
        #${MODAL_ID} .fg-work-grid { grid-template-columns: 1fr; }
      }
      #${MODAL_ID} .fg-perf-hud {
        display: none;
        position: fixed;
        left: 12px;
        bottom: 12px;
        z-index: 2147483647;
        padding: 4px 9px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.86);
        color: #f8fafc;
        font-size: 11px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        pointer-events: none;
        box-shadow: 0 2px 8px rgba(0,0,0,0.28);
      }
            #${MODAL_ID} .fg-franchise-bar {
        display: none; align-items: center; justify-content: space-between; gap: 8px;
        padding: 6px 10px; margin-bottom: 6px; border-radius: 9px;
        background: var(--fg-card-soft); border: 1px solid var(--fg-border); font-size: 12px;
      }
      #${MODAL_ID} .fg-franchise-card {
        border-color: var(--fg-pin-bd) !important;
        background: var(--fg-pin-bg) !important;
      }
      #${MODAL_ID} .fg-franchise-tag {
        display: inline-block; font-size: 10px; font-weight: 700; padding: 1px 5px;
        border-radius: 5px; background: var(--fg-brand); color: var(--fg-brand-tx);
        margin-right: 4px; vertical-align: 1px;
      }
      #${MODAL_ID} .fg-work-card { contain: layout style paint;
        padding: 11px 13px !important;
        border-radius: 10px !important;
        transition: border-color 0.14s ease, transform 0.12s ease;
      }
      #${MODAL_ID} .fg-work-card:hover { border-color: #ff2e88 !important; }
      #${MODAL_ID} .fg-list, #${MODAL_ID} #fg_outfit_list {
        gap: 0 !important;
        border-top: 1px solid var(--fg-border);
      }
      #${MODAL_ID} .fg-list > div, #${MODAL_ID} .fg-char-row {
        border: none !important;
        border-bottom: 1px solid var(--fg-border) !important;
        border-radius: 0 !important;
        background: transparent !important;
        padding: 11px 6px !important;
      }
      #${MODAL_ID} .fg-coord-row {
        border: none !important;
        border-bottom: 1px solid var(--fg-border) !important;
        border-radius: 0 !important;
        background: transparent !important;
        padding: 12px 6px 12px 14px !important;
      }
      #${MODAL_ID} .fg-coord-row.worn {
        background: var(--fg-pin-bg) !important;
        border-radius: 8px !important;
        margin: 4px 0;
      }
      #${MODAL_ID} .fg-pager, #${MODAL_ID} .fg-sticky-pager {
        position: sticky;
        bottom: -18px;
        z-index: 4;
        background: var(--fg-card);
        border-top: 1px solid var(--fg-border);
        margin: 8px -16px -14px;
        padding: 9px 16px;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 12px;
      }
      #${MODAL_ID} .fg-breadcrumb {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 10px;
        margin-bottom: 10px;
        border-bottom: 1px solid var(--fg-border);
      }
      #${MODAL_ID} .fg-outfit-send-preview {
        margin-top: 8px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--fg-card-soft);
        border: 1px solid var(--fg-border);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        line-height: 1.5;
        color: var(--fg-muted);
        white-space: pre-wrap;
        word-break: break-word;
      }

      /* 单行横向滑动分类胶囊轨（消灭多行杂乱小框！） */
      #${MODAL_ID} #fg_outfit_cats {
        display: flex;
        flex-wrap: nowrap;
        overflow-x: auto;
        gap: 6px;
        padding-bottom: 4px;
        margin-top: 2px;
        scrollbar-width: none;
      }
      #${MODAL_ID} #fg_outfit_cats::-webkit-scrollbar { display: none; }
      #${MODAL_ID} #fg_outfit_cats .fg-btn { flex-shrink: 0; border-radius: 999px; }

      /* Coord 时尚票根换装卡 */
      #${MODAL_ID} .fg-coord-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        padding: 11px 13px 11px 16px;
        border-radius: 11px;
        border: 1px solid var(--fg-border);
        background: var(--fg-card);
        position: relative;
        overflow: hidden;
        transition: border-color 0.14s ease, transform 0.12s ease;
      }
      #${MODAL_ID} .fg-coord-row::before {
        content: "";
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        width: 4px;
        background: var(--fg-coord-bar);
      }
      #${MODAL_ID} .fg-coord-row.worn {
        border-color: var(--fg-pin-bd);
        background: var(--fg-pin-bg);
      }
      #${MODAL_ID} .fg-otag-pill {
        display: inline-block;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10.5px;
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--fg-card-soft);
        color: var(--fg-muted);
        margin-top: 4px;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      #${MODAL_ID} .fg-btn {
        background: var(--fg-brand);
        color: var(--fg-brand-tx);
        border: 1px solid transparent;
        border-radius: 999px;
        padding: 6px 13px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        transition: transform 0.12s ease, opacity 0.14s ease, background 0.14s ease;
      }
      #${MODAL_ID} .fg-btn:hover { opacity: 0.90; }
      #${MODAL_ID} .fg-btn:active { transform: scale(0.95); }
      #${MODAL_ID} .fg-btn:disabled { opacity: 0.40; cursor: not-allowed; }
      #${MODAL_ID} .fg-btn.sec {
        background: var(--fg-card-soft);
        color: var(--fg-text);
        border: 1px solid var(--fg-border);
      }
      #${MODAL_ID} .fg-btn.green { background: var(--fg-brand); color: var(--fg-brand-tx); }
      #${MODAL_ID}[data-skin="prichan-live"] .fg-hd .fg-btn.green {
        background: #ff2e88;
        color: #ffffff;
        box-shadow: 0 3px 10px rgba(255, 46, 136, 0.35);
      }
      #${MODAL_ID} .fg-btn.danger { background: #dc2626; color: #ffffff; }
      #${MODAL_ID} .fg-btn.sm { padding: 5px 11px; font-size: 11.5px; }

      #${MODAL_ID} .fg-input, #${MODAL_ID} .fg-select, #${MODAL_ID} .fg-textarea {
        background: var(--fg-input);
        color: var(--fg-text);
        border: 1px solid var(--fg-border);
        border-radius: 10px;
        padding: 8px 12px;
        font-size: 12.5px;
        outline: none;
        transition: border-color 0.14s ease;
      }
      #${MODAL_ID} .fg-input:focus, #${MODAL_ID} .fg-select:focus, #${MODAL_ID} .fg-textarea:focus {
        border-color: #ff2e88;
      }
      #${MODAL_ID} .fg-input { flex: 1; min-width: 130px; }
      #${MODAL_ID} .fg-textarea { width: 100%; box-sizing: border-box; min-height: 70px; resize: vertical; }

      @media (max-width: 480px) {
        #${MODAL_ID} .fg-hd { padding: 13px 13px 0 !important; gap: 10px !important; }
        #${MODAL_ID} .fg-brand-mark { width: 26px; height: 26px; }
        #${MODAL_ID} .fg-title { font-size: 14.5px; }
        #${MODAL_ID} .fg-subtitle { font-size: 8.5px; letter-spacing: 0.10em; }
        #${MODAL_ID} .fg-skin-toggle { padding: 4px 8px; font-size: 10.5px; }
        #${MODAL_ID} .fg-hd .fg-btn.sm { padding: 4px 9px; font-size: 10.5px; }
        #${MODAL_ID} .fg-tab { font-size: 11.5px; gap: 3px; padding: 7px 2px 9px; }
        #${MODAL_ID} .fg-kpi-val { font-size: 18px; }
      }

      #${MODAL_ID} .fg-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
      #${MODAL_ID} { --fg-base: clamp(11.5px, 0.42vw + 10.2px, 14.5px); font-size: calc(var(--fg-base) * var(--fg-fs, 1)); }
      #${MODAL_ID} .fg-body { font-size: calc(var(--fg-base) * var(--fg-fs, 1)); }
      #${MODAL_ID} .fg-btn { font-size: calc(var(--fg-base) * 0.92 * var(--fg-fs, 1)); }
      #${MODAL_ID} .fg-btn.sm { font-size: calc(var(--fg-base) * 0.88 * var(--fg-fs, 1)); }
      #${MODAL_ID} .fg-chip { font-size: calc(var(--fg-base) * 0.92 * var(--fg-fs, 1)); }
      #${MODAL_ID} .fg-input, #${MODAL_ID} .fg-select { font-size: calc(var(--fg-base) * 0.92 * var(--fg-fs, 1)); max-width: 100%; box-sizing: border-box; }
      #${MODAL_ID} label { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; max-width: 100%; }
      #${MODAL_ID} input[type="checkbox"] {
        -webkit-appearance: none !important;
        appearance: none !important;
        display: inline-grid !important;
        place-content: center !important;
        width: 17px !important;
        height: 17px !important;
        min-width: 17px !important;
        min-height: 17px !important;
        margin: 0 !important;
        padding: 0 !important;
        border-radius: 5px !important;
        border: 1.8px solid var(--fg-muted, #94a3b8) !important;
        background: var(--fg-input, #ffffff) !important;
        box-shadow: none !important;
        cursor: pointer !important;
        flex-shrink: 0 !important;
        vertical-align: middle !important;
        position: relative !important;
        transition: background 0.14s ease, border-color 0.14s ease !important;
      }
      #${MODAL_ID} input[type="checkbox"]::before,
      #${MODAL_ID} input[type="checkbox"]::after {
        content: "" !important;
        display: none !important;
      }
      #${MODAL_ID} input[type="checkbox"]:checked {
        background: var(--fg-brand, #e11d74) !important;
        border-color: var(--fg-brand, #e11d74) !important;
      }
      #${MODAL_ID} input[type="checkbox"]:checked::after {
        content: "" !important;
        display: block !important;
        width: 4.5px !important;
        height: 8.5px !important;
        border: solid var(--fg-brand-tx, #ffffff) !important;
        border-width: 0 2.2px 2.2px 0 !important;
        transform: rotate(45deg) translate(-0.5px, -0.8px) !important;
        background: transparent !important;
      }
      #${MODAL_ID} .fg-muted { font-size: calc(11.5px * var(--fg-fs, 1)); }
      #${MODAL_ID} .fg-work-title, #${MODAL_ID} .fg-work-card strong { font-size: calc(13px * var(--fg-fs, 1)); }
      #${MODAL_ID} .fg-kw-line { margin-top: 4px; font-size: calc(11.5px * var(--fg-fs, 1)); color: var(--fg-muted); line-height: 1.45; word-break: break-word; }
      #${MODAL_ID} .fg-char-card { display: flex; flex-direction: column; gap: 6px; width: 100%; box-sizing: border-box; }
      #${MODAL_ID} .fg-char-head { display: flex; align-items: center; gap: 6px; min-width: 0; width: 100%; }
      #${MODAL_ID} .fg-char-name { font-size: calc(13.5px * var(--fg-fs, 1)); font-weight: 700; color: var(--fg-text); white-space: nowrap; flex-shrink: 0; max-width: 55%; overflow: hidden; text-overflow: ellipsis; }
      #${MODAL_ID} .fg-tax-bar {
        display: none; align-items: center; gap: 5px; margin-bottom: 8px;
        overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none;
        padding: 2px 0;
      }
      #${MODAL_ID} .fg-tax-bar::-webkit-scrollbar { display: none; }
      #${MODAL_ID} .fg-tax-pill {
        flex: 0 0 auto; padding: 4px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
        border: 1px solid var(--fg-border); background: var(--fg-card-soft); color: var(--fg-tx);
        cursor: pointer; white-space: nowrap; line-height: 1.3;
      }
      #${MODAL_ID} .fg-tax-pill.active {
        background: var(--fg-brand); color: var(--fg-brand-tx); border-color: var(--fg-brand);
      }
      #${MODAL_ID} .fg-tax-dim {
        flex: 0 0 auto; padding: 4px 8px; border-radius: 7px; font-size: 11px; font-weight: 700;
        border: 1px dashed var(--fg-brand); background: transparent; color: var(--fg-brand);
        cursor: pointer; white-space: nowrap;
      }
      #${MODAL_ID} .fg-skin-badge {
        display: inline-flex; align-items: center; gap: 3px; font-size: 11px; font-weight: 700;
        padding: 2px 7px; border-radius: 999px; background: var(--fg-pin-bg);
        border: 1px solid var(--fg-pin-bd); color: var(--fg-brand); cursor: pointer; flex-shrink: 0;
      }
      #${MODAL_ID} .fg-skin-children {
        margin: 4px 0 2px 10px; padding-left: 8px; border-left: 2px solid var(--fg-pin-bd);
        display: flex; flex-direction: column; gap: 6px;
      }
      #${MODAL_ID} .fg-char-work-pill { display: inline-block; font-size: calc(10.5px * var(--fg-fs, 1)); color: var(--fg-muted); background: rgba(128,128,128,.09); border: 1px solid var(--fg-border); border-radius: 999px; padding: 1px 7px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      #${MODAL_ID} .fg-char-foot { display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; }
      #${MODAL_ID} .fg-kw-badge { display: inline-block; padding: 1px 6px; margin: 1px 4px 1px 0; border-radius: 999px; font-size: 10.5px; background: rgba(128,128,128,.12); color: var(--fg-text); border: 1px solid var(--fg-border); }
      #${MODAL_ID} .fg-kw-badge.direct { background: rgba(16,185,129,.12); border-color: rgba(16,185,129,.35); color: #059669; }
      #${MODAL_ID}.dark .fg-kw-badge.direct { color: #34d399; }
      #${MODAL_ID} .fg-kw-drawer { margin-top: 8px; padding: 10px 12px; border-radius: 10px; background: rgba(128,128,128,.06); border: 1px solid var(--fg-border); font-size: 11.5px; line-height: 1.55; }
      #${MODAL_ID} .fg-kw-drawer-sec { margin-top: 6px; }
      #${MODAL_ID} .fg-kw-drawer-sec:first-child { margin-top: 0; }
      #${MODAL_ID} .fg-kw-drawer pre { margin: 4px 0 0; padding: 8px; border-radius: 8px; background: var(--fg-bg); border: 1px solid var(--fg-border); font-size: 11px; white-space: pre-wrap; word-break: break-word; max-height: 140px; overflow: auto; }
      #${MODAL_ID} .fg-item-wrap { contain: layout style; padding: 8px 0; border-bottom: 1px solid var(--fg-border); }
      #${MODAL_ID} .fg-item-wrap:last-child { border-bottom: none; }
      #${MODAL_ID} .fg-item-wrap > .fg-item { border-bottom: none; padding: 0; }
      #${MODAL_ID} .fg-item-actions { display: flex; gap: 6px; align-items: center; flex-shrink: 0; }
      #${MODAL_ID} .fg-batch-bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 6px 0 8px; padding: 7px 9px; border-radius: 9px; background: rgba(128,128,128,.08); border: 1px dashed var(--fg-border); }
      #${MODAL_ID} .fg-batch-bar .fg-btn:disabled { opacity: .45; cursor: not-allowed; }
      #${MODAL_ID} .fg-chip.selectable { user-select: none; cursor: pointer; }
      #${MODAL_ID} .fg-chip.selectable.sel { outline: 2px solid var(--fg-accent, #10b981); outline-offset: 1px; background: rgba(16,185,129,.18) !important; border-color: rgba(16,185,129,.6) !important; font-weight: 600; }
      #${MODAL_ID} .fg-chip.blk.floor-hit { border-color: rgba(245,158,11,.7) !important; background: rgba(245,158,11,.14) !important; }
      #${MODAL_ID} .fg-floor-tag { display: inline-block; margin-left: 4px; padding: 0 5px; border-radius: 999px; font-size: 10px; background: rgba(245,158,11,.24); color: #b45309; font-weight: 600; }
      #${MODAL_ID}.dark .fg-floor-tag { color: #fbbf24; }
      #${MODAL_ID} .fg-chip {
        background: var(--fg-green-bg);
        color: var(--fg-green-tx);
        border: 1px solid var(--fg-green-bd);
        border-radius: 999px;
        padding: 3px 10px;
        font-size: 12px;
        font-weight: 500;
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      #${MODAL_ID} .fg-chip.pin {
        background: var(--fg-pin-bg);
        color: var(--fg-pin-tx);
        border-color: var(--fg-pin-bd);
      }
      #${MODAL_ID} .fg-chip.blk {
        background: var(--fg-card-soft);
        color: var(--fg-muted);
        border-color: var(--fg-border);
        text-decoration: line-through;
      }
      #${MODAL_ID} .fg-chip.work {
        background: var(--fg-card-soft);
        color: var(--fg-text);
        border-color: var(--fg-border);
        cursor: pointer;
      }
      #${MODAL_ID} .fg-chip.work.sel {
        background: var(--fg-accent);
        color: #fff;
        border-color: var(--fg-accent);
      }
      #${MODAL_ID} .fg-chip button {
        background: none;
        border: none;
        color: inherit;
        cursor: pointer;
        padding: 0 2px;
        font-size: 13px;
      }

      #${MODAL_ID} .fg-muted { color: var(--fg-muted); font-size: 11.5px; line-height: 1.5; }
      #${MODAL_ID} .fg-preview {
        margin-top: 6px;
        background: var(--fg-input);
        border: 1px solid var(--fg-border);
        border-radius: 9px;
        padding: 8px 10px;
        font-size: 11.5px;
        color: var(--fg-text);
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 260px;
        overflow-y: auto;
      }
      #${MODAL_ID} .fg-list {
        max-height: clamp(220px, calc(var(--fg-vh, 800px) - 330px), 640px);
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
        overscroll-behavior: contain;
        will-change: scroll-position;
        transform: translateZ(0);
        margin-top: 6px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      #${MODAL_ID} .fg-item {
        background: var(--fg-input);
        border: 1px solid var(--fg-border);
        border-radius: 9px;
        padding: 7px 10px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      /* 4等分大类分段条（绝不折行） */
      #${MODAL_ID} .fg-cat-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 5px;
        margin-bottom: 8px;
      }
      #${MODAL_ID} .fg-cat-btn {
        border: 1px solid var(--fg-border);
        background: var(--fg-card-soft);
        color: var(--fg-text);
        border-radius: 10px;
        padding: 6px 2px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 1px;
        line-height: 1.2;
        transition: all 0.14s ease;
      }
      #${MODAL_ID} .fg-cat-btn .fg-cat-lb { font-size: 11.5px; font-weight: 700; white-space: nowrap; }
      #${MODAL_ID} .fg-cat-btn .fg-cat-ct { font-size: 10px; color: var(--fg-muted); }
      #${MODAL_ID} .fg-cat-btn.sel {
        background: var(--fg-accent);
        border-color: var(--fg-accent);
        color: #fff;
        box-shadow: 0 3px 10px rgba(37, 99, 235, 0.22);
      }
      #${MODAL_ID} .fg-cat-btn.sel .fg-cat-ct { color: rgba(255, 255, 255, 0.85); }

      /* 子风格横向滑动细条（不占纵向空间） */
      #${MODAL_ID} .fg-sub-scroll {
        display: flex;
        flex-wrap: nowrap;
        gap: 6px;
        overflow-x: auto;
        padding-bottom: 4px;
        margin-bottom: 6px;
        -webkit-overflow-scrolling: touch;
        scrollbar-width: none;
      }
      #${MODAL_ID} .fg-sub-scroll::-webkit-scrollbar { display: none; }
      #${MODAL_ID} .fg-sub-pill {
        flex: 0 0 auto;
        border: 1px solid var(--fg-border);
        background: var(--fg-input);
        color: var(--fg-muted);
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 11px;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
      }
      #${MODAL_ID} .fg-sub-pill.sel {
        background: var(--fg-accent-soft);
        color: var(--fg-accent);
        border-color: var(--fg-accent);
      }

      /* 搜索与排序单行工具条 */
      #${MODAL_ID} .fg-toolbar {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: nowrap;
        margin-bottom: 8px;
      }
      #${MODAL_ID} .fg-toolbar .fg-input {
        min-width: 0;
        flex: 1;
        padding: 6px 10px;
        font-size: 12px;
      }
      #${MODAL_ID} .fg-toolbar .fg-select {
        flex: 0 0 auto;
        padding: 6px 8px;
        font-size: 11.5px;
      }

      /* 2列整齐作品卡片网格（告别杂乱胶囊堆） */
      #${MODAL_ID} .fg-work-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 7px;
        max-height: clamp(220px, calc(var(--fg-vh, 800px) - 340px), 620px);
        overflow-y: auto;
        padding: 2px 1px;
        -webkit-overflow-scrolling: touch;
      }
      @media (min-width: 760px) {
        #${MODAL_ID} .fg-work-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
      }
      @media (max-width: 640px) {
        #${MODAL_ID} {
          max-width: 100% !important;
          height: calc(var(--fg-vh, 800px) - 46px) !important;
          border-radius: 16px !important;
        }
        #${MODAL_ID} .fg-work-grid {
          max-height: clamp(200px, calc(var(--fg-vh, 800px) - 360px), 560px);
        }
        #${MODAL_ID} .fg-list {
          max-height: clamp(200px, calc(var(--fg-vh, 800px) - 340px), 560px);
        }
      }
      #${MODAL_ID} .fg-work-card {
        background: var(--fg-input);
        border: 1px solid var(--fg-border);
        border-radius: 10px;
        padding: 7px 9px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
        text-align: left;
        transition: border-color 0.14s ease, background 0.14s ease;
      }
      #${MODAL_ID} .fg-work-card.sel {
        background: var(--fg-accent-soft);
        border-color: var(--fg-accent);
        box-shadow: inset 3px 0 0 var(--fg-accent);
      }
      #${MODAL_ID} .fg-wc-name {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--fg-text);
        line-height: 1.35;
        white-space: normal;
        word-break: break-word;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      #${MODAL_ID} .fg-work-card.sel .fg-wc-name { color: var(--fg-accent); }
      #${MODAL_ID} .fg-wc-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        font-size: 10.5px;
        color: var(--fg-muted);
      }
      #${MODAL_ID} .fg-wc-yr {
        background: var(--fg-card);
        border: 1px solid var(--fg-border);
        border-radius: 5px;
        padding: 0 5px;
        font-size: 10px;
        color: var(--fg-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 72%;
      }
      #${MODAL_ID} .fg-wc-cnt {
        font-weight: 600;
        color: var(--fg-muted);
        white-space: nowrap;
      }

      /* 永不折行的简洁三段分页栏 */
      #${MODAL_ID} .fg-pager {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: nowrap;
        gap: 8px;
        margin-top: 9px;
        padding-top: 8px;
        border-top: 1px solid var(--fg-border);
      }
      #${MODAL_ID} .fg-pager button {
        flex: 0 0 auto;
        white-space: nowrap;
      }
      #${MODAL_ID} .fg-pager button:disabled {
        opacity: 0.42;
        cursor: not-allowed;
      }
      #${MODAL_ID} .fg-pager-txt {
        font-size: 11.5px;
        color: var(--fg-muted);
        white-space: nowrap;
        text-align: center;
      }
      #${MODAL_ID} summary { cursor: pointer; font-weight: 600; color: var(--fg-accent); user-select: none; }
    `;
    topDoc.head.appendChild(style);
  }

  function mountExtensionsMenuItem() {
    const menu = topDoc.getElementById('extensionsMenu');
    if (!menu || topDoc.getElementById(MENU_ITEM_ID)) return;
    const item = topDoc.createElement('div');
    item.id = MENU_ITEM_ID;
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.style.cursor = 'pointer';
    item.innerHTML = `<i class="fa-solid fa-book-open" style="color:#16a34a;"></i><span>同人图鉴 · 绿灯联动</span>`;
    item.addEventListener('click', () => {
      toggleModal();
    });
    menu.appendChild(item);
  }

  function setupFloatDrag(btn) {
    let startY = 0;
    let startPct = cfg.floatTopPct;
    let moved = false;

    const onStart = (clientY) => {
      startY = clientY;
      startPct = cfg.floatTopPct;
      moved = false;
    };
    const onMove = (clientY) => {
      const dy = clientY - startY;
      if (Math.abs(dy) > 6) moved = true;
      if (!moved) return;
      const vh = topWin.innerHeight || 700;
      cfg.floatTopPct = clampInt(startPct + (dy / vh) * 100, 12, 88, 74);
      btn.style.top = `${cfg.floatTopPct}%`;
    };
    const onEnd = () => {
      if (moved) saveCfg();
    };

    btn.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches[0]) onStart(e.touches[0].clientY);
    }, { passive: true });
    btn.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches[0]) onMove(e.touches[0].clientY);
    }, { passive: true });
    btn.addEventListener('touchend', onEnd);

    btn.addEventListener('click', (e) => {
      if (moved) {
        e.preventDefault();
        moved = false;
        return;
      }
      toggleModal();
    });
  }

  const CTRL_KEY = '__ST_FANWORK_GREENLIGHT_CTRL__';
  const INSTANCE_ID = `${SCRIPT_VERSION}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  function purgeStaleDOM() {
    for (const id of [FLOAT_ID, TOAST_ID, BACKDROP_ID, STYLE_ID, MENU_ITEM_ID]) {
      const el = topDoc.getElementById(id);
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
  }

  function getMountRoot() {
    return topDoc.documentElement || topDoc.body;
  }

  function syncViewportBox() {
    const bd = topDoc.getElementById(BACKDROP_ID);
    const md = topDoc.getElementById(MODAL_ID);
    if (!bd || !md) return;
    const vv = topWin.visualViewport;
    const vh = Math.max(320, Math.floor((vv && vv.height) ? vv.height : (topWin.innerHeight || 700)));
    const offsetTop = (vv && typeof vv.offsetTop === 'number') ? Math.max(0, Math.floor(vv.offsetTop)) : 0;
    bd.style.top = `${offsetTop}px`;
    bd.style.height = `${vh}px`;
    md.style.setProperty('--fg-vh', `${vh}px`);
    md.style.maxHeight = `${Math.max(280, vh - 44)}px`;
  }

  let vpResizeHandler = null;

  function mountUI() {
    if (vpResizeHandler) {
      try {
        topWin.removeEventListener('resize', vpResizeHandler);
        if (topWin.visualViewport) topWin.visualViewport.removeEventListener('resize', vpResizeHandler);
      } catch {}
      vpResizeHandler = null;
    }
    purgeStaleDOM();
    injectStyles();
    mountExtensionsMenuItem();
    const root = getMountRoot();

    if (!topDoc.getElementById(TOAST_ID)) {
      const toast = topDoc.createElement('div');
      toast.id = TOAST_ID;
      toast.setAttribute('data-tt-mobile-surface', 'free-window');
      root.appendChild(toast);
    }

    let floatBtn = topDoc.getElementById(FLOAT_ID);
    if (!floatBtn) {
      floatBtn = topDoc.createElement('button');
      floatBtn.id = FLOAT_ID;
      floatBtn.type = 'button';
      floatBtn.setAttribute('data-tt-mobile-surface', 'free-window');
      floatBtn.title = '同人图鉴 · 绿灯联动（可上下拖动，或在面板彻底隐藏）';
      setupFloatDrag(floatBtn);
      root.appendChild(floatBtn);
    }
    floatBtn.style.top = `${cfg.floatTopPct}%`;

    if (topDoc.getElementById(BACKDROP_ID)) return;
    const backdrop = topDoc.createElement('div');
    backdrop.id = BACKDROP_ID;
    backdrop.setAttribute('data-tt-mobile-surface', 'backdrop');
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });

    const modal = topDoc.createElement('div');
    modal.id = MODAL_ID;
    modal.setAttribute('data-tt-mobile-surface', 'fullscreen-window');
    // 阻止面板内滑动事件冒泡到酒馆底层，防止手机 Edge/Chrome 划不动
    modal.addEventListener('touchmove', (e) => { e.stopPropagation(); }, { passive: true });
    modal.addEventListener('wheel', (e) => { e.stopPropagation(); }, { passive: true });
    modal.innerHTML = `
      <div class="fg-hd">
        ${UI_ICONS.sparkleBg}
        <div class="fg-hd-top">
          <div class="fg-brand-wrap">
            <div class="fg-brand-mark">${UI_ICONS.star}</div>
            <div class="fg-title-stack">
              <span id="fg_brand_title" class="fg-title">同人图鉴</span>
              <span class="fg-subtitle"><span class="fg-onair-dot"></span><span id="fg_brand_sub">ON AIR · ATLAS ${SCRIPT_VERSION}</span></span>
            </div>
          </div>
          <div class="fg-hd-actions">
            <button id="fg_power_quick" class="fg-skin-toggle" type="button" title="一键暂停或恢复自动绿灯扫描">● 运行中</button>
            <button id="fg_quick_scan" class="fg-btn sm green" type="button">扫描</button>
            <button id="fg_close_btn" class="fg-close" type="button" aria-label="关闭">×</button>
          </div>
        </div>
        <div class="fg-tabs">
          <button class="fg-tab active" data-tab="status" type="button">${UI_ICONS.status}<span>状态</span></button>
          <button class="fg-tab" data-tab="works" type="button">${UI_ICONS.works}<span>作品</span></button>
          <button class="fg-tab" data-tab="outfits" type="button">${UI_ICONS.outfits}<span>服装</span></button>
          <button class="fg-tab" data-tab="settings" type="button">${UI_ICONS.settings}<span>设置</span></button>
          <button class="fg-tab" data-tab="guide" type="button"><svg class="fg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg><span>说明</span></button>
        </div>
      </div>

      <div class="fg-body">
        <!-- TAB 1: 实时状态 -->
        <div class="fg-pane active" data-pane="status">
          <div class="fg-kpi-grid">
            <button id="fg_kpi_btn_works" class="fg-kpi" type="button" title="点击直达作品与角色库">
              <span class="fg-kpi-label">01 / 角色库 ›</span>
              <span id="fg_kpi_total" class="fg-kpi-val">0</span>
            </button>
            <button id="fg_kpi_btn_scan" class="fg-kpi" type="button" title="点击立即扫描刷新绿灯角色">
              <span class="fg-kpi-label">02 / 绿灯中 ↻</span>
              <span id="fg_kpi_active" class="fg-kpi-val">0</span>
            </button>
            <button id="fg_kpi_btn_outfits" class="fg-kpi" type="button" title="点击直达独立服装区换装">
              <span class="fg-kpi-label">03 / 服装区 ›</span>
              <span id="fg_kpi_outfits" class="fg-kpi-val">0 / 0</span>
            </button>
          </div>
          <div class="fg-card">
            <div class="fg-row" style="flex-wrap:wrap;gap:6px;">
              <strong id="fg_active_title">当前绿灯中转角色（0 人）</strong>
              <div style="display:flex;flex-wrap:wrap;gap:5px;">
                <button id="fg_active_batch_btn" class="fg-btn sm sec" type="button" style="display:none;">批量管理</button>
                <button id="fg_batch_undo_btn" class="fg-btn sm sec" type="button" style="display:none;">↩ 撤销</button>
                <button id="fg_clear_pins" class="fg-btn sm sec" type="button">清空手动</button>
                <button id="fg_clear_blocks" class="fg-btn sm sec" type="button" style="display:none;">恢复屏蔽</button>
              </div>
            </div>
            <div id="fg_scope_bar" class="fg-muted" style="margin-bottom:4px;"></div>
            <div id="fg_active_batch_bar" class="fg-batch-bar" style="display:none;">
              <button id="fg_active_sel_all" class="fg-btn sm sec" type="button">全选</button>
              <button id="fg_active_blk_sel" class="fg-btn sm danger" type="button" disabled>屏蔽所选 (0)</button>
              <button id="fg_active_keep_sel" class="fg-btn sm green" type="button" disabled>只留所选 (0)</button>
              <button id="fg_active_batch_done" class="fg-btn sm sec" type="button">完成</button>
            </div>
            <div id="fg_active_chips" class="fg-chips"></div>
            <div id="fg_active_detail" class="fg-kw-drawer" style="display:none;"></div>
          </div>

          <div class="fg-card">
            <div class="fg-row" style="flex-wrap:wrap;gap:6px;">
              <strong id="fg_blocked_title">🚫 屏蔽名单（0 人）</strong>
              <div style="display:flex;flex-wrap:wrap;gap:5px;">
                <button id="fg_blk_floor_btn" class="fg-btn sm green" type="button" style="display:none;">恢复本楼命中 (0)</button>
                <button id="fg_blk_batch_btn" class="fg-btn sm sec" type="button" style="display:none;">批量恢复</button>
                <button id="fg_clear_blocks_card" class="fg-btn sm sec" type="button" style="display:none;">全部恢复</button>
              </div>
            </div>
            <div id="fg_blocked_search_row" class="fg-row" style="display:none;">
              <input id="fg_blocked_search" class="fg-input" type="text" placeholder="搜角色名或作品名筛选，支持全选批量恢复..." />
            </div>
            <div id="fg_blk_batch_bar" class="fg-batch-bar" style="display:none;">
              <button id="fg_blk_sel_vis" class="fg-btn sm sec" type="button">全选当前筛选 (0)</button>
              <button id="fg_blk_sel_floor" class="fg-btn sm sec" type="button" style="display:none;">选中本楼命中 (0)</button>
              <button id="fg_blk_restore_sel" class="fg-btn sm green" type="button" disabled>恢复所选 (0)</button>
              <button id="fg_blk_batch_done" class="fg-btn sm sec" type="button">完成</button>
            </div>
            <div id="fg_blocked_chips" class="fg-chips">
              <span class="fg-muted">暂无屏蔽角色（在上方命中胶囊点 × 可临时屏蔽误触发，随时可在这里恢复）</span>
            </div>
          </div>

          <div class="fg-card">
            <div class="fg-row">
              <strong>📋 扫描诊断</strong>
              <span id="fg_diag_meta" class="fg-muted">尚未扫描</span>
            </div>
            <div id="fg_diag_wb" class="fg-muted">世界书：尚未写入</div>
            <div id="fg_diag_chatu8" class="fg-muted">智绘姬：尚未同步</div>
            <div id="fg_diag_preview" class="fg-preview">等待扫描（收到 AI 回复或点右上角「立即扫描」后这里会显示完整清洗正文）</div>
          </div>

          <details class="fg-card">
            <summary>🧪 粘贴文本自检（验证花式格式清洗与命中）</summary>
            <div style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
              <textarea id="fg_test_input" class="fg-textarea" placeholder="粘贴任意带 <think> / HTML / **加粗** 的回复测试..."></textarea>
              <div class="fg-row">
                <button id="fg_test_run" class="fg-btn sm" type="button">测试清洗并匹配</button>
                <span id="fg_test_stat" class="fg-muted"></span>
              </div>
              <div id="fg_test_out" class="fg-preview" style="display:none;"></div>
            </div>
          </details>
        </div>

        <!-- TAB 2: 全作品分级目录 & 手动中转（App 书架卡片风） -->
        <div class="fg-pane" data-pane="works">
          <div id="fg_works_dir_card" class="fg-card">
            <div class="fg-row" style="margin-bottom:8px;">
              <strong id="fg_work_header" style="font-size:13.5px;">全作品目录</strong>
              <div style="display:flex;gap:6px;align-items:center;">
                <div style="display:flex;gap:6px;align-items:center;"><button id="fg_diy_new_btn" class="fg-btn sm green" type="button">＋ 自建DIY</button><button id="fg_open_global_char" class="fg-btn sm sec" type="button">直接搜角色 ›</button></div>
                <button id="fg_scope_clear" class="fg-btn sm sec" type="button" style="display:none;">恢复全库扫描</button>
              </div>
            </div>
            <div id="fg_cat_bar" class="fg-cat-grid"></div>
            <div id="fg_sub_bar" class="fg-sub-scroll" style="display:none;"></div>
            <div class="fg-toolbar">
              <input id="fg_work_search" class="fg-input" type="text" placeholder="搜作品名 / 年份 / 风格..." />
              <select id="fg_work_sort" class="fg-select">
                <option value="year_desc">新→老</option>
                <option value="year_asc">老→新</option>
                <option value="count_desc">热门</option>
              </select>
            </div>
            <div class="fg-toolbar" style="margin-top:6px;">
              <select id="fg_work_region" class="fg-select" style="flex:1;min-width:0;">
                <option value="all">🌍 全部地区</option>
                <option value="jp">🇯🇵 日本</option>
                <option value="cn">🇨🇳 中国</option>
                <option value="west">🌎 欧美</option>
                <option value="kr">🇰🇷 韩国</option>
                <option value="other">🌐 其他/企划</option>
              </select>
              <select id="fg_work_era" class="fg-select" style="flex:1;min-width:0;">
                <option value="all">📅 全部年代</option>
                <option value="2020s">2020s (2020+)</option>
                <option value="2010s">2010s (2010-19)</option>
                <option value="2000s">2000s (2000-09)</option>
                <option value="1990s">90年代 (1990-99)</option>
                <option value="pre1990">80年代及更早</option>
                <option value="unknown">待补年份</option>
              </select>
            </div>
            <div id="fg_franchise_bar" class="fg-franchise-bar"><span id="fg_franchise_title" style="font-weight:700;"></span><button id="fg_franchise_back" class="fg-btn sm sec" type="button">← 返回全作品</button></div>
          <div id="fg_work_chips" class="fg-work-grid"></div>
            <div id="fg_work_pager" class="fg-pager">
              <button id="fg_work_prev" class="fg-btn sm sec" type="button">‹ 上页</button>
              <span id="fg_work_page_info" class="fg-pager-txt">1 / 1 页</span>
              <button id="fg_work_next" class="fg-btn sm sec" type="button">下页 ›</button>
            </div>
          </div>

          <div id="fg_works_char_card" class="fg-card" style="display:none;">
            <div class="fg-breadcrumb">
              <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                <button id="fg_back_to_works" class="fg-btn sm sec" type="button">← 返回作品</button>
                <strong id="fg_char_scope_title" style="font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">全部作品角色</strong>
              </div>
              <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;"><button id="fg_fold_skins_btn" class="fg-btn sm sec" type="button" style="display:none;" title="折叠或展开同角色多套皮肤/形态">折叠皮肤</button><button id="fg_toggle_scope_btn" class="fg-btn sm sec" type="button" style="display:none;">仅扫此作品</button></div>
            </div>
            <div class="fg-toolbar" style="margin-bottom:6px;">
              <input id="fg_char_search" class="fg-input" type="text" placeholder="搜角色名或别名（如：企业、胡德）..." />
              <button id="fg_char_search_btn" class="fg-btn sm" type="button">搜索</button>
            </div>
            <div class="fg-toolbar" style="margin-bottom:8px;gap:6px;">
              <select id="fg_char_gender" class="fg-select" style="flex:1;min-width:0;">
                <option value="all">性别: 全部</option>
                <option value="1">女</option>
                <option value="2">男</option>
                <option value="3">非人/其他</option>
              </select>
              <select id="fg_char_hair" class="fg-select" style="flex:1;min-width:0;">
                <option value="0">发色: 全部</option>
                <option value="4">黑发</option>
                <option value="8">棕发</option>
                <option value="16">金/黄发</option>
                <option value="32">白/银/灰发</option>
                <option value="64">蓝/青发</option>
                <option value="128">粉发</option>
                <option value="256">红发</option>
                <option value="512">紫发</option>
                <option value="1024">绿发</option>
                <option value="2048">橙发</option>
                <option value="4096">多色/渐变</option>
              </select>
              <select id="fg_char_eye" class="fg-select" style="flex:1;min-width:0;">
                <option value="0">瞳色: 全部</option>
                <option value="16384">蓝/青瞳</option>
                <option value="32768">棕瞳</option>
                <option value="65536">红瞳</option>
                <option value="131072">绿瞳</option>
                <option value="262144">紫瞳</option>
                <option value="524288">金/黄/琥珀</option>
                <option value="1048576">黑瞳</option>
                <option value="2097152">粉瞳</option>
                <option value="4194304">灰/白/银</option>
                <option value="8388608">橙瞳</option>
                <option value="16777216">异色瞳</option>
              </select>
              <button id="fg_char_trait_reset" class="fg-btn sm sec" type="button" style="display:none;flex-shrink:0;">重置</button>
            </div>
            <div id="fg_taxonomy_bar" class="fg-tax-bar"></div>
            <div id="fg_char_list" class="fg-list"></div>
            <div id="fg_char_pager" class="fg-pager" style="display:none;">
              <button id="fg_char_prev" class="fg-btn sm sec" type="button">‹ 上页</button>
              <span id="fg_char_page_info" class="fg-pager-txt">1 / 1 页</span>
              <button id="fg_char_next" class="fg-btn sm sec" type="button">下页 ›</button>
            </div>
          </div>
        </div>


        <!-- TAB 2.5: 服装区（专属校服/制服/礼装独立中转） -->
        <div class="fg-pane" data-pane="outfits">
          <div class="fg-card">
            <div class="fg-row">
              <strong id="fg_outfit_active_title">👗 当前服装区已启用（0 件）</strong>
              <button id="fg_clear_outfit_pins" class="fg-btn sm sec" type="button">清空已穿</button>
            </div>
            <div class="fg-row" style="margin-top:6px;gap:12px;flex-wrap:wrap;">
              <label style="display:flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
                <input id="fg_outfit_enable" type="checkbox" /> 启用服装区中转
              </label>
              <label style="display:flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;" title="默认关闭以防正文误触，推荐平时在下方手动点选需要穿的专属服装">
                <input id="fg_outfit_auto" type="checkbox" /> 允许正文关键词自动触发（默认关闭防误触）
              </label>
            </div>
            <div id="fg_outfit_active_chips" class="fg-chips" style="margin-top:6px;">
              <span class="fg-muted">当前未穿戴专属服装（点击下方「穿上」即以常驻中转发送给智绘姬，脱下即撤回，不占角色名额）</span>
            </div>
            <details id="fg_outfit_preview_box" style="margin-top:8px;display:none;">
              <summary class="fg-muted" style="font-size:11.5px;cursor:pointer;">查看实际发送的服装世界书文本</summary>
              <div id="fg_outfit_send_preview" class="fg-outfit-send-preview"></div>
            </details>
          </div>

          <div class="fg-card">
            <div class="fg-row" style="margin-bottom:6px;">
              <strong id="fg_outfit_lib_title">🧥 专属服饰 / 校服 / 制服库（0 件）</strong>
              <span id="fg_outfit_page_info" class="fg-muted"></span>
            </div>
            <div id="fg_outfit_cats" class="fg-chips" style="margin-bottom:6px;"></div>
            <div class="fg-row" style="margin-bottom:6px;">
              <input id="fg_outfit_search" class="fg-input" type="text" placeholder="搜校服/制服/作品名或英文tag（如 花咲川、特雷森、秀尽、鬼杀队、阿拜多斯）..." />
            </div>
            <div id="fg_outfit_list" style="display:flex;flex-direction:column;gap:6px;"></div>
            <div class="fg-sticky-pager">
              <button id="fg_outfit_prev" class="fg-btn sm sec" type="button">‹ 上页</button>
              <span id="fg_outfit_pager_mid" class="fg-muted" style="font-size:12px;">1 / 1 页</span>
              <button id="fg_outfit_next" class="fg-btn sm sec" type="button">下页 ›</button>
            </div>
          </div>
        </div>

        <!-- TAB 3: 词库管理与设置 -->
        <div class="fg-pane" data-pane="settings">
          <div class="fg-card">
            <div class="fg-row">
              <strong>☁️ 云端在线下载资料库（免传大文件）</strong>
            </div>
            <div class="fg-toolbar" style="margin-bottom:6px;">
              <input id="fg_cloud_url" class="fg-input" type="text" placeholder="填入 GitHub/直链 manifest.json 地址" />
              <button id="fg_cloud_dl" class="fg-btn sm green" type="button">下载/更新</button>
            </div>
            <div id="fg_cloud_msg" class="fg-muted">支持 GitHub Raw / jsDelivr 自动加速回退，全库仅 5.9 MB，自动解压写入本地。</div>
          </div>

          <div class="fg-card">
            <div class="fg-row">
              <strong id="fg_pack_stat">未导入数据包</strong>
            </div>
            <div class="fg-row" style="gap:6px;">
              <label class="fg-btn sm" style="display:inline-block;">
                📥 覆盖导入全库
                <input id="fg_file_full" type="file" accept=".json,.gz,application/json,application/gzip" style="display:none;" />
              </label>
              <label class="fg-btn sm green" style="display:inline-block;">
                ➕ 增量合并去重
                <input id="fg_file_merge" type="file" accept=".json,.gz,application/json,application/gzip" style="display:none;" />
              </label>
              <button id="fg_export_pack" class="fg-btn sm sec" type="button">导出备份</button>
              <button id="fg_health_btn" class="fg-btn sm sec" type="button">🩺 体检</button>
              <button id="fg_chatu8_diag_btn" class="fg-btn sm sec" type="button">🔍 查智绘姬结构</button>
              <button id="fg_dedup_btn" class="fg-btn sm sec" type="button" style="display:none;">🧹 一键去重</button>
              <button id="fg_rollback_btn" class="fg-btn sm sec" type="button" style="display:none;">↩️ 撤销导入</button>
            </div>
            <div class="fg-row">
              <label class="fg-muted"><input id="fg_merge_overwrite" type="checkbox" /> 增量合并时覆盖同名角色（不勾则自动跳过重复）</label>
            </div>
            <div id="fg_import_msg" class="fg-muted">支持本脚本数据包 JSON 或任意标准酒馆世界书单卷 JSON 直接去重合并。</div>
          </div>

          <div class="fg-card">
            <div class="fg-row">
              <label>悬浮球样式
                <select id="fg_float_mode" class="fg-select">
                  <option value="edge">贴边微条（不挡画面·推荐）</option>
                  <option value="pill">磨砂小胶囊（可上下拖动）</option>
                  <option value="hidden">完全隐藏（用魔棒菜单/脚本按钮）</option>
                </select>
              </label>
              <label>界面主题
                <select id="fg_skin_sel" class="fg-select" title="切换界面皮肤（支持持续扩展）">${SKIN_REGISTRY.map((s) => `<option value="${s.id}">${s.label}</option>`).join('')}</select>
                <select id="fg_theme_sel" class="fg-select">
                  <option value="light">极简浅色</option>
                  <option value="dark">深色夜间</option>
                </select>
              </label>
              <label>字体大小
                <select id="fg_font_scale" class="fg-select">
                  <option value="auto">按屏幕自动适配（推荐）</option>
                  <option value="0.9">紧凑小号 (90%)</option>
                  <option value="1">标准比例 (100%)</option>
                  <option value="1.12">舒适偏大 (112%)</option>
                  <option value="1.25">护眼大号 (125%)</option>
                </select>
              </label>
            </div>
            <div class="fg-row">
              <label>扫描对象
                <select id="fg_role" class="fg-select">
                  <option value="assistant">仅 AI 输出（推荐）</option>
                  <option value="all">AI 输出 + 玩家输入</option>
                </select>
              </label>
              <label>最近
                <select id="fg_depth" class="fg-select">
                  <option value="1">1 楼</option>
                  <option value="2">2 楼</option>
                  <option value="3">3 楼</option>
                  <option value="4">4 楼</option>
                  <option value="5">5 楼</option>
                </select>
              </label>
              <label>上限
                <select id="fg_max" class="fg-select">
                  <option value="8">8 人</option>
                  <option value="12">12 人</option>
                  <option value="20">20 人</option>
                  <option value="30">30 人</option>
                </select>
              </label>
            </div>
            <div class="fg-row">
              <label><input id="fg_enabled" type="checkbox" /> 自动绿灯同步</label>
              <label><input id="fg_auto_select" type="checkbox" /> 自动勾智绘姬白名单</label>
              <label><input id="fg_clean_text" type="checkbox" /> 清洗思维链/HTML</label>
            </div>
            <div class="fg-row">
              <label><input id="fg_skin_filter" type="checkbox" /> 未点名皮肤防刷屏</label>
              <label><input id="fg_skip_greeting" type="checkbox" /> 跳过开场白(第0楼)</label>
              <label><input id="fg_toast_toggle" type="checkbox" /> 命中顶部轻提示</label>
            </div>
          </div>

          <div class="fg-card">
            <div class="fg-card-hd"><span>🔬 性能诊断探针（120Hz / 10万词库排查）</span></div>
            <div class="fg-row" style="gap:6px;flex-wrap:wrap;margin-top:6px;">
              <button id="fg_perf_fps_btn" class="fg-btn sm sec" type="button">开启实时 FPS 监测</button>
              <button id="fg_perf_bench_btn" class="fg-btn sm green" type="button">⚡ 一键性能压测</button>
              <button id="fg_perf_copy_btn" class="fg-btn sm sec" type="button">📋 复制诊断报告</button>
            </div>
            <pre id="fg_perf_out" class="fg-diag-pre" style="margin:8px 0 0;padding:8px 10px;max-height:220px;overflow-y:auto;overflow-x:hidden;background:var(--fg-input);border:1px solid var(--fg-border);border-radius:8px;font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-word;width:100%;box-sizing:border-box;">点击「⚡ 一键性能压测」或「开启实时 FPS 监测」后，这里会列出每一环节的真实毫秒耗时与帧率数据。</pre>
          </div>

          <div class="fg-row" style="justify-content:flex-end;">
            <button id="fg_clear_db" class="fg-btn sm danger" type="button">清空本地 IndexedDB 词库</button>
          </div>
        </div>

        <!-- TAB GUIDE: 内置使用说明页 -->
        <div class="fg-pane" data-pane="guide">
          <div class="fg-card">
            <div class="fg-row" style="margin-bottom:8px;">
              <strong style="font-size:14px;">📖 同人图鉴 · 使用说明（${SCRIPT_VERSION}）</strong>
              <button id="fg_guide_back" class="fg-btn sm sec" type="button">← 返回</button>
            </div>
            <div class="fg-muted" style="font-size:12px;line-height:1.65;">
              本脚本自动扫描最近 AI 回复中的同人角色，将命中角色的 5 行画图设定动态写入中转世界书（<code>${RELAY_BOOK_NAME}</code>），并自动同步给智绘姬（<code>st-chatu8</code>），实现十万级词库零卡顿、低 Token 消耗出图。
            </div>
          </div>

          <div class="fg-card">
            <strong style="font-size:13px;">🚀 新手三步上手</strong>
            <ol style="margin:6px 0 0 18px;padding:0;font-size:12px;line-height:1.7;">
              <li><b>导入词库</b>：切到「词库设置」，点「☁️ 检查并下载云端最新词库」（或手动导入本地 <code>.json.gz</code> 数据包）。</li>
              <li><b>开启自动扫描</b>：确认顶栏显示「● 运行中」，回到酒馆正常聊天，AI 回复后自动亮绿灯并写入中转书。</li>
              <li><b>检查命中</b>：打开「实时状态」可查看本楼命中的角色胶囊，点击胶囊可展开完整触发词与实际写入正文。</li>
            </ol>
          </div>

          <div class="fg-card">
            <strong style="font-size:13px;">🎛️ 常用操作速查</strong>
            <ul style="margin:6px 0 0 18px;padding:0;font-size:12px;line-height:1.7;">
              <li><b>固定常驻（手动中转）</b>：在「作品分类 → 角色列表」点「手动中转」，该角色会无视文本常驻绿灯，适合主角或跨楼出场。</li>
              <li><b>防误触屏蔽</b>：在「实时状态」点「批量管理」或直接点角色屏蔽，可按单人或整楼一键屏蔽，并支持「↩ 撤销」与随时恢复。</li>
              <li><b>多维筛选找角色</b>：作品广场支持按<b>大类 / 子风格 / 地区 / 年代 / 大系列</b>筛选；点「直接搜角色」支持按<b>性别 + 发色 + 瞳色</b>任意组合筛选全库角色。</li>
              <li><b>作品内细分筛选与皮肤折叠（新）</b>：进入热门大作（云端 <code>v3.1</code> 已覆盖 83 部大作、343 个专属分组，如阵营 / 势力 / 学院 / 乐队 / 职阶 / 国度）后，角色列表顶部会自动出现细分胶囊栏；点「🧬 折叠皮肤」可将同角色多形态或换装收纳为一栏，点击即可展开挑选。</li>
              <li><b>独立服装区</b>：默认关闭正文自动触发防误触，每件衣服支持点「详情」展开查看完整发送提示词并一键复制，也可点「穿上 / 脱下」常驻中转。</li>
              <li><b>DIY 修改与自建 OC</b>：任意角色可点「✏️ DIY」修改触发词或画图设定，也能点「＋ 自建DIY」捏原创角色；所有 DIY 独立保存，云端更新词库不会覆盖。</li>
            </ul>
          </div>

          <div class="fg-card">
            <strong style="font-size:13px;">🛠️ 常见排查（没出图 / 没命中看这里）</strong>
            <ul style="margin:6px 0 0 18px;padding:0;font-size:12px;line-height:1.7;">
              <li><b>第 0 楼开场白没扫到？</b>脚本默认开启「跳过第 0 楼开场白」防开局误触，聊一轮让 AI 回复第 2 楼即可，或在「词库设置」里关掉该开关。</li>
              <li><b>重名角色没触发？</b>只有全局唯一全名支持直通；常见短名（如「企业」「爱丽丝」）需在对话上下文里同时出现作品名，或在作品广场里手动固定。</li>
              <li><b>智绘姬没勾上世界书？</b>先切到「实时状态」看「智绘姬同步」诊断行；确认智绘姬扩展已启用并处于当前浏览器环境。</li>
              <li><b>导入出错想反悔？</b>在「词库设置」点「↩ 回滚到上次快照」即可无损恢复上一个可用词库版本。</li>
            </ul>
          </div>
        </div>
      </div>
      <div id="fg_diy_overlay" style="display:none;position:fixed;inset:0;z-index:2147483647;background:rgba(10,12,20,0.62);align-items:center;justify-content:center;padding:12px;box-sizing:border-box;">
        <div style="width:100%;max-width:460px;max-height:86vh;overflow-y:auto;background:var(--fg-card);color:var(--fg-text);border:1px solid var(--fg-border);border-radius:14px;padding:14px;box-sizing:border-box;display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong id="fg_diy_title" style="font-size:14px;">✏️ DIY 编辑角色词条</strong>
            <button id="fg_diy_close" class="fg-btn sm sec" type="button">✕ 关闭</button>
          </div>
          <div class="fg-muted" style="font-size:11px;">所有 DIY 修改与自建角色均独立保存，云端更新词库时自动叠加保留、永不丢失。</div>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
            <span>角色显示名</span>
            <input id="fg_diy_name" class="fg-input" type="text" placeholder="例如：帆羽来爱 / 我的自建OC" />
          </label>
          <label id="fg_diy_work_wrap" style="display:none;flex-direction:column;gap:4px;font-size:12px;">
            <span>所属作品名（留空归入「我的 DIY 自建」）</span>
            <input id="fg_diy_work" class="fg-input" type="text" placeholder="例如：我的 DIY 自建" />
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
            <span>主触发词（用英文逗号 , 或中文逗号 ， 分隔）</span>
            <input id="fg_diy_keys" class="fg-input" type="text" placeholder="例如：帆羽来爱, 帆羽克蕾亚, Cure Eclair" />
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
            <span>辅助触发词（可选，留空=出现主词即直接触发）</span>
            <input id="fg_diy_sec" class="fg-input" type="text" placeholder="例如：名侦探光之美少女, 探Q" />
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
            <span>写入世界书的 5 行画图设定正文</span>
            <textarea id="fg_diy_content" class="fg-input" rows="6" style="font-family:monospace;font-size:11.5px;resize:vertical;" placeholder="角色名，角色的tag是xxx，作品名是yyy。&#10;角色的外貌tag是..."></textarea>
          </label>
          <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:2px;">
            <button id="fg_diy_reset" class="fg-btn sm danger" type="button" style="display:none;margin-right:auto;">↩ 恢复原版</button>
            <button id="fg_diy_cancel" class="fg-btn sm sec" type="button">取消</button>
            <button id="fg_diy_save" class="fg-btn sm green" type="button">💾 保存并立即生效</button>
          </div>
        </div>
      </div>
      <div id="fg_perf_hud" class="fg-perf-hud"></div>
    `;

    backdrop.appendChild(modal);
    root.appendChild(backdrop);
    vpResizeHandler = () => { if (backdrop.classList.contains('open')) syncViewportBox(); };
    try {
      topWin.addEventListener('resize', vpResizeHandler);
      if (topWin.visualViewport) topWin.visualViewport.addEventListener('resize', vpResizeHandler);
    } catch {}

    // 绑定 Tab 切换
    let lastNonGuideTab = 'status';
    modal.querySelectorAll('.fg-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const nextTab = tabBtn.getAttribute('data-tab') || 'status';
        if (activeTab && activeTab !== 'guide' && nextTab === 'guide') lastNonGuideTab = activeTab;
        activeTab = nextTab;
        modal.querySelectorAll('.fg-tab').forEach((b) => b.classList.toggle('active', b === tabBtn));
        modal.querySelectorAll('.fg-pane').forEach((p) => p.classList.toggle('active', p.getAttribute('data-pane') === activeTab));
        if (activeTab === 'works') {
          renderWorkChips();
          renderCharList();
        } else if (activeTab === 'outfits') {
          renderOutfitTab();
        }
      });
    });

    modal.querySelector('#fg_close_btn').addEventListener('click', closeModal);
    modal.querySelector('#fg_quick_scan').addEventListener('click', () => runSync(true, '手动点击扫描'));
    modal.querySelector('#fg_guide_back')?.addEventListener('click', () => switchToTab(lastNonGuideTab || 'status'));

    function switchToTab(tabName) {
      const btn = modal.querySelector(`.fg-tab[data-tab="${tabName}"]`);
      if (btn) btn.click();
    }

    function applySkinVisuals() {
      const skinId = getSkinObj(cfg.skin).id;
      modal.setAttribute('data-skin', skinId);
      const isLive = skinId === 'prichan-live';
      const bTitle = modal.querySelector('#fg_brand_title');
      if (bTitle) bTitle.textContent = '同人图鉴';
      const bSub = modal.querySelector('#fg_brand_sub');
      if (bSub) bSub.textContent = `ON AIR · ATLAS ${SCRIPT_VERSION}`;
      const floatEl = topDoc.getElementById(FLOAT_ID);
      if (floatEl) floatEl.classList.toggle('skin-subtle', !isLive);
      const pwrBtn = modal.querySelector('#fg_power_quick');
      if (pwrBtn) {
        pwrBtn.textContent = cfg.enabled ? '● 运行中' : '○ 已暂停';
        pwrBtn.classList.toggle('paused', !cfg.enabled);
      }
    }

    modal.querySelector('#fg_power_quick')?.addEventListener('click', () => {
      cfg.enabled = !cfg.enabled;
      saveCfg();
      applySkinVisuals();
      updatePanelUI();
      if (cfg.enabled) {
        showToast('🟢 已恢复自动绿灯扫描');
        runSync(true, '顶栏恢复扫描');
      } else {
        showToast('⏸ 已暂停自动扫描（手动中转与服装区仍可操作）');
      }
    });
    modal.querySelector('#fg_kpi_btn_works')?.addEventListener('click', () => switchToTab('works'));
    modal.querySelector('#fg_kpi_btn_scan')?.addEventListener('click', () => runSync(true, '仪表条快捷扫描'));
    modal.querySelector('#fg_kpi_btn_outfits')?.addEventListener('click', () => switchToTab('outfits'));

    function syncWorksViewMode() {
      const dirCard = modal.querySelector('#fg_works_dir_card');
      const charCard = modal.querySelector('#fg_works_char_card');
      const showChars = worksViewMode === 'chars' || Boolean(selectedWorkTag);
      if (dirCard) dirCard.style.display = showChars ? 'none' : 'block';
      if (charCard) charCard.style.display = showChars ? 'block' : 'none';
    }
    const resetCharTraitControls = () => {
      selectedCharGender = 'all'; selectedCharHair = 0; selectedCharEye = 0;
      const gEl = modal.querySelector('#fg_char_gender'); if (gEl) gEl.value = 'all';
      const hEl = modal.querySelector('#fg_char_hair'); if (hEl) hEl.value = '0';
      const eEl = modal.querySelector('#fg_char_eye'); if (eEl) eEl.value = '0';
      const rBtn = modal.querySelector('#fg_char_trait_reset'); if (rBtn) rBtn.style.display = 'none';
    };
    modal.querySelector('#fg_back_to_works')?.addEventListener('click', () => {
      selectedWorkTag = '';
      selectedFacetIdx = 0;
      selectedFacetGroup = 'all';
      expandedPersonaKeys.clear();
      worksViewMode = 'dir';
      const inp = modal.querySelector('#fg_char_search');
      if (inp) inp.value = '';
      resetCharTraitControls();
      syncWorksViewMode();
      renderWorkChips();
    });
    modal.querySelector('#fg_open_global_char')?.addEventListener('click', () => {
      selectedWorkTag = '';
      worksViewMode = 'chars';
      charPage = 1;
      syncWorksViewMode();
      renderCharList();
      setTimeout(() => modal.querySelector('#fg_char_search')?.focus(), 40);
    });

    modal.querySelector('#fg_skin_sel')?.addEventListener('change', (e) => {
      cfg.skin = e.target.value || SKIN_REGISTRY[0].id;
      saveCfg();
      applySkinVisuals();
      updatePanelUI();
    });
    applySkinVisuals();


    // 云端一键下载/更新
    modal.querySelector('#fg_cloud_url').addEventListener('change', (e) => {
      cfg.manifestUrl = (e.target.value || '').trim();
      saveCfg();
    });
    modal.querySelector('#fg_cloud_dl').addEventListener('click', async () => {
      const urlEl = modal.querySelector('#fg_cloud_url');
      const msgEl = modal.querySelector('#fg_cloud_msg');
      const btn = modal.querySelector('#fg_cloud_dl');
      const url = (urlEl && urlEl.value ? urlEl.value : '').trim();
      cfg.manifestUrl = url;
      saveCfg();
      if (btn) btn.disabled = true;
      try {
        await downloadCloudPack(url, (t) => { if (msgEl) msgEl.textContent = t; });
      } catch (err) {
        if (msgEl) msgEl.textContent = `云端下载失败：${err && err.message ? err.message : String(err)}`;
        showToast(`🔴 云端下载失败`, true);
      } finally {
        if (btn) btn.disabled = false;
        updatePanelUI();
      }
    });

    // 导入/增量合并/导出
    modal.querySelector('#fg_file_full').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const msgEl = modal.querySelector('#fg_import_msg');
      try { await importFullPack(file, (t) => { msgEl.textContent = t; }); }
      catch (err) { msgEl.textContent = `导入失败：${err && err.message ? err.message : String(err)}`; }
      finally { e.target.value = ''; updatePanelUI(); }
    });

    modal.querySelector('#fg_file_merge').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const msgEl = modal.querySelector('#fg_import_msg');
      const ow = Boolean(modal.querySelector('#fg_merge_overwrite').checked);
      try { await importMergePack(file, ow, (t) => { msgEl.textContent = t; }); }
      catch (err) { msgEl.textContent = `合并失败：${err && err.message ? err.message : String(err)}`; }
      finally { e.target.value = ''; updatePanelUI(); }
    });

    modal.querySelector('#fg_export_pack').addEventListener('click', exportCurrentPack);

    // 服装区事件绑定与渲染
    renderOutfitTab = function renderOutfitTabImpl() {
      const libTitle = modal.querySelector('#fg_outfit_lib_title');
      if (libTitle) libTitle.textContent = `专属服饰 / 校服库（${outfits.length.toLocaleString()} 件）`;

      const actTitle = modal.querySelector('#fg_outfit_active_title');
      if (actTitle) actTitle.textContent = `当前已穿戴服装（${lastMatchedOutfits.length} 件）`;

      const enEl = modal.querySelector('#fg_outfit_enable');
      if (enEl) enEl.checked = cfg.enableOutfits !== false;
      const autoEl = modal.querySelector('#fg_outfit_auto');
      if (autoEl) autoEl.checked = cfg.outfitAutoTrigger === true;

      const actChips = modal.querySelector('#fg_outfit_active_chips');
      if (actChips) {
        actChips.innerHTML = '';
        if (lastMatchedOutfits.length === 0) {
          actChips.innerHTML = '<span class="fg-muted">当前未穿戴专属服装（在下方搜索并点击「穿上」即可手动加入绿灯中转，不占角色名额）</span>';
        } else {
          for (const item of lastMatchedOutfits) {
            const chip = topDoc.createElement('span');
            chip.className = item.pinned ? 'fg-chip pin' : 'fg-chip';
            chip.textContent = `${item.pinned ? '★ ' : '✦ '}${item.name}`;
            const rm = topDoc.createElement('button');
            rm.type = 'button';
            rm.textContent = '×';
            rm.title = '脱下 / 移出中转';
            rm.addEventListener('click', () => {
              cfg.pinnedOutfitIds = (cfg.pinnedOutfitIds || []).filter((x) => x !== item.oid);
              saveCfg();
              runSync(true, `脱下 ${item.name}`);
            });
            chip.appendChild(rm);
            actChips.appendChild(chip);
          }
        }
      }

      // 分类胶囊
      const catsEl = modal.querySelector('#fg_outfit_cats');
      if (catsEl) {
        const catMap = new Map();
        for (const o of outfits) {
          const c = o[6] || '其他服饰';
          catMap.set(c, (catMap.get(c) || 0) + 1);
        }
        const cats = [['all', outfits.length], ...Array.from(catMap.entries()).sort((a, b) => b[1] - a[1])];
        catsEl.innerHTML = '';
        for (const [cName, cnt] of cats) {
          const btn = topDoc.createElement('button');
          btn.type = 'button';
          btn.className = `fg-btn sm ${selectedOutfitCat === cName ? 'green' : 'sec'}`;
          btn.textContent = cName === 'all' ? `全部 (${cnt})` : `${cName} (${cnt})`;
          btn.addEventListener('click', () => {
            selectedOutfitCat = cName;
            outfitPage = 1;
            renderOutfitTab();
          });
          catsEl.appendChild(btn);
        }
      }

      // 搜索过滤 + 分页列表
      const q = (modal.querySelector('#fg_outfit_search')?.value || '').trim().toLowerCase();
      const matchedIdx = [];
      for (let i = 0; i < outfits.length; i++) {
        const o = outfits[i];
        if (selectedOutfitCat !== 'all' && (o[6] || '其他服饰') !== selectedOutfitCat) continue;
        if (q && !outfitHaystack[i].includes(q)) continue;
        matchedIdx.push(i);
      }

      const totalPages = Math.max(1, Math.ceil(matchedIdx.length / OUTFIT_PAGE_SIZE));
      if (outfitPage > totalPages) outfitPage = totalPages;
      const start = (outfitPage - 1) * OUTFIT_PAGE_SIZE;
      const slice = matchedIdx.slice(start, start + OUTFIT_PAGE_SIZE);

      const pageInfo = modal.querySelector('#fg_outfit_page_info');
      if (pageInfo) pageInfo.textContent = `共 ${matchedIdx.length} 件`;
      const pMid = modal.querySelector('#fg_outfit_pager_mid');
      if (pMid) pMid.textContent = `第 ${outfitPage} / ${totalPages} 页`;
      const prevBox = modal.querySelector('#fg_outfit_preview_box');
      const prevTxt = modal.querySelector('#fg_outfit_send_preview');
      if (prevBox && prevTxt) {
        if (lastMatchedOutfits.length > 0) {
          prevBox.style.display = 'block';
          prevTxt.textContent = lastMatchedOutfits.map((it) => {
            const oRec = outfits[it.idx];
            const mode = it.pinned ? '常驻中转' : '绿灯触发';
            const kStr = oRec && Array.isArray(oRec[1]) ? oRec[1].join(' / ') : '';
            const sStr = oRec && Array.isArray(oRec[2]) ? oRec[2].join(' / ') : '';
            return `【${mode} · ${it.name}】\n触发词：${kStr}${sStr ? ` | 辅助词：${sStr}` : ''}\n${oRec ? oRec[3] : ''}`;
          }).join('\n\n');
        } else {
          prevBox.style.display = 'none';
          prevTxt.textContent = '';
        }
      }

      const listEl = modal.querySelector('#fg_outfit_list');
      if (listEl) {
        listEl.innerHTML = '';
        if (outfits.length === 0) {
          listEl.innerHTML = '<div class="fg-muted">当前词库包未包含服装区数据，请到「⚙️ 词库设置」点击云端更新获取最新带服装区的版本。</div>';
        } else if (slice.length === 0) {
          listEl.innerHTML = '<div class="fg-muted">没有搜到匹配的专属服装，试试换个学校名、作品名或英文 tag。</div>';
        } else {
          const pinSet = new Set(cfg.pinnedOutfitIds || []);
          for (const idx of slice) {
            const o = outfits[idx];
            const oid = outfitIds[idx];
            const isPinned = pinSet.has(oid);
            const row = topDoc.createElement('div');
            row.className = `fg-coord-row${isPinned ? ' worn' : ''}`;
            const left = topDoc.createElement('div');
            left.style.cssText = 'min-width:0;flex:1;';
            const titleDiv = topDoc.createElement('div');
            titleDiv.style.cssText = 'font-weight:700;font-size:13px;word-break:break-word;';
            titleDiv.textContent = `${o[0]} `;
            const badge = topDoc.createElement('span');
            badge.className = 'fg-muted';
            badge.style.cssText = 'font-weight:500;font-size:11.5px;';
            badge.textContent = `· ${o[7] || o[5] || ''}`;
            titleDiv.appendChild(badge);
            const rawC = String(o[3] || '');
            const mOtag = rawC.match(/服装的tag是([^，,\n。]+)/);
            const mDet = rawC.match(/服装细节tag是([^。\n]+)/);
            const pill = topDoc.createElement('div');
            pill.className = 'fg-otag-pill';
            pill.title = mDet ? mDet[1] : rawC;
            pill.textContent = mOtag ? mOtag[1].trim() : (mDet ? mDet[1] : '');
            const keysArr = Array.isArray(o[1]) ? o[1] : [];
            const secArr = Array.isArray(o[2]) ? o[2] : [];
            const kwDiv = topDoc.createElement('div');
            kwDiv.className = 'fg-muted';
            kwDiv.style.cssText = 'font-size:11px;margin-top:3px;word-break:break-word;';
            kwDiv.textContent = `触发词：${keysArr.join(' / ') || '无'}${secArr.length > 0 ? `  ·  辅助词：${secArr.slice(0, 4).join(' / ')}` : ''}`;
            left.appendChild(titleDiv);
            left.appendChild(pill);
            left.appendChild(kwDiv);

            row.style.flexWrap = 'wrap';
            const btnCol = topDoc.createElement('div');
            btnCol.style.cssText = 'display:flex;flex-direction:column;gap:5px;flex-shrink:0;align-items:stretch;';
            const actBtn = topDoc.createElement('button');
            actBtn.type = 'button';
            actBtn.className = `fg-btn sm ${isPinned ? 'green' : 'sec'}`;
            actBtn.textContent = isPinned ? '★ 已穿' : '✦ 穿上';
            actBtn.addEventListener('click', () => {
              const prevOutfits = Array.isArray(cfg.pinnedOutfitIds) ? cfg.pinnedOutfitIds.slice() : [];
              if (pinSet.has(oid)) {
                cfg.pinnedOutfitIds = prevOutfits.filter((x) => x !== oid);
              } else {
                cfg.pinnedOutfitIds = [...prevOutfits, oid];
              }
              if (!saveCfg()) {
                cfg.pinnedOutfitIds = prevOutfits;
                showToast('本地存储空间已满，服装设置保存失败', true);
                return;
              }
              runSync(true, pinSet.has(oid) ? `脱下 ${o[0]}` : `穿上 ${o[0]}`);
              renderOutfitTab();
            });
            const detailBox = topDoc.createElement('div');
            detailBox.className = 'fg-kw-drawer';
            detailBox.style.cssText = 'display:none;flex:0 0 100%;width:100%;box-sizing:border-box;';
            const tagOnlyText = Array.from(new Set([mOtag ? mOtag[1].trim() : '', ...(mDet ? mDet[1].split(/[,，]+/).map((s) => s.trim()) : [])].filter(Boolean))).join(', ') || rawC;
            const dActions = topDoc.createElement('div');
            dActions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;';
            const cpTagBtn = topDoc.createElement('button');
            cpTagBtn.type = 'button';
            cpTagBtn.className = 'fg-btn sm sec';
            cpTagBtn.textContent = '📋 复制英文tag';
            cpTagBtn.addEventListener('click', () => copyTextCompat(tagOnlyText, '已复制服装英文 tag'));
            const cpAllBtn = topDoc.createElement('button');
            cpAllBtn.type = 'button';
            cpAllBtn.className = 'fg-btn sm sec';
            cpAllBtn.textContent = '📋 复制完整提示词';
            cpAllBtn.addEventListener('click', () => copyTextCompat(rawC, '已复制完整服装设定'));
            dActions.appendChild(cpTagBtn);
            dActions.appendChild(cpAllBtn);
            const dPre = topDoc.createElement('pre');
            dPre.style.userSelect = 'text';
            dPre.textContent = rawC;
            detailBox.appendChild(dActions);
            detailBox.appendChild(dPre);

            const detBtn = topDoc.createElement('button');
            detBtn.type = 'button';
            detBtn.className = 'fg-btn sm sec';
            detBtn.textContent = '详情';
            detBtn.addEventListener('click', () => {
              const show = detailBox.style.display === 'none';
              detailBox.style.display = show ? 'block' : 'none';
              detBtn.textContent = show ? '收起' : '详情';
            });
            btnCol.appendChild(actBtn);
            btnCol.appendChild(detBtn);
            row.appendChild(left);
            row.appendChild(btnCol);
            row.appendChild(detailBox);
            listEl.appendChild(row);
          }
        }
      }
      const prevBtn = modal.querySelector('#fg_outfit_prev');
      const nextBtn = modal.querySelector('#fg_outfit_next');
      if (prevBtn) prevBtn.disabled = outfitPage <= 1;
      if (nextBtn) nextBtn.disabled = outfitPage >= totalPages;
    }

    modal.querySelector('#fg_outfit_enable')?.addEventListener('change', (e) => {
      cfg.enableOutfits = Boolean(e.target.checked);
      saveCfg();
      runSync(true, cfg.enableOutfits ? '启用服装区' : '关闭服装区');
    });
    modal.querySelector('#fg_outfit_auto')?.addEventListener('change', (e) => {
      cfg.outfitAutoTrigger = Boolean(e.target.checked);
      saveCfg();
      runSync(true, cfg.outfitAutoTrigger ? '开启服装正文自动触发' : '切回服装手动中转');
    });
    modal.querySelector('#fg_clear_outfit_pins')?.addEventListener('click', () => {
      cfg.pinnedOutfitIds = [];
      saveCfg();
      runSync(true, '清空服装区手动中转');
      renderOutfitTab();
    });
    modal.querySelector('#fg_outfit_search')?.addEventListener('input', () => {
      clearTimeout(outfitSearchTimer);
      outfitSearchTimer = setTimeout(() => {
        outfitPage = 1;
        renderOutfitTab();
      }, 120);
    });
    modal.querySelector('#fg_outfit_prev')?.addEventListener('click', () => {
      if (outfitPage > 1) { outfitPage--; renderOutfitTab(); }
    });
    modal.querySelector('#fg_outfit_next')?.addEventListener('click', () => {
      outfitPage++; renderOutfitTab();
    });


    modal.querySelector('#fg_chatu8_diag_btn').addEventListener('click', async () => {
      const msgEl = modal.querySelector('#fg_import_msg');
      const ctx = getSTContext();
      const found = findChatu8Config(ctx);
      let realUids = [];
      try {
        if (typeof getWorldbook === 'function') {
          const wb = await getWorldbook(RELAY_BOOK_NAME);
          realUids = (wb || []).slice(0, 6).map((e) => ({ uid: e.uid, en: e.enabled, n: (e.name || '').slice(0, 10) }));
        }
      } catch (e) { realUids = [String(e)]; }

      const wbc = found && found.conf ? found.conf.worldBookConfig : null;
      const sampleWbSel = wbc && wbc.worldBookSelections ? JSON.stringify(wbc.worldBookSelections).slice(0, 220) : 'none';
      const sampleEntKeys = wbc && wbc.worldEntrySelections ? Object.keys(wbc.worldEntrySelections).slice(0, 6) : [];
      const relayEntVal = wbc && wbc.worldEntrySelections && wbc.worldEntrySelections[RELAY_BOOK_NAME]
        ? JSON.stringify(wbc.worldEntrySelections[RELAY_BOOK_NAME]).slice(0, 220)
        : 'none';
      const otherKeys = wbc ? Object.keys(wbc) : [];
      const summary = [
        `extKey=${found ? found.key : 'null'}`,
        `wbcKeys=${JSON.stringify(otherKeys)}`,
        `wbSel=${sampleWbSel}`,
        `entBooks=${JSON.stringify(sampleEntKeys)}`,
        `relayEnt=${relayEntVal}`,
        `realWB=${JSON.stringify(realUids)}`,
      ].join(' | ');
      if (msgEl) msgEl.textContent = summary;
      try {
        if (topWin.navigator && topWin.navigator.clipboard) {
          await topWin.navigator.clipboard.writeText(summary);
          showToast('已复制脱敏诊断结构');
        }
      } catch {}
    });

    modal.querySelector('#fg_health_btn').addEventListener('click', () => {
      const msgEl = modal.querySelector('#fg_import_msg');
      const dedupBtn = modal.querySelector('#fg_dedup_btn');
      if (records.length === 0) { msgEl.textContent = '词库为空，请先导入数据包。'; return; }
      const r = healthAuditRecords(records);
      msgEl.textContent = `🩺 体检完成：共 ${r.total.toLocaleString()} 条（唯一主键 ${r.unique.toLocaleString()}）· 重复 ${r.dupCount} 条 · 缺作品名 ${r.missingWork} · 空主词 ${r.emptyKeys} · 单字裸词 ${r.oneCharNaked} · Schema v${PACK_SCHEMA_VERSION}`;
      if (dedupBtn) dedupBtn.style.display = r.dupCount > 0 ? 'inline-block' : 'none';
    });

    modal.querySelector('#fg_dedup_btn').addEventListener('click', () => withImportLock(async () => {
      const msgEl = modal.querySelector('#fg_import_msg');
      try {
        const fullSnap = await getFullPackSnapshotAsync();
        const { removed, cleanPack } = deduplicateCurrentRecords(fullSnap.records);
        await savePackToDB(cleanPack);
        let backupSaved = false;
        try { await saveBackupToDB(fullSnap); backupSaved = true; } catch { hasBackup = false; }
        buildIndex(cleanPack);
        const snapNote = backupSaved ? '，已留存回滚快照' : '，⚠️回滚快照写入失败';
        msgEl.textContent = `🧹 去重完成：已清理 ${removed} 条重复（当前 ${records.length.toLocaleString()} 条唯一角色${snapNote}）`;
        modal.querySelector('#fg_dedup_btn').style.display = 'none';
        updatePanelUI();
        await runSync(true, '一键去重清理');
      } catch (err) {
        msgEl.textContent = `去重中止（已保护原词库）：${err && err.message ? err.message : String(err)}`;
      }
    }));

    modal.querySelector('#fg_rollback_btn').addEventListener('click', async () => {
      const msgEl = modal.querySelector('#fg_import_msg');
      try { await rollbackLastImport((t) => { msgEl.textContent = t; }); }
      catch (err) { msgEl.textContent = `回滚失败：${err && err.message ? err.message : String(err)}`; }
      finally { updatePanelUI(); }
    });

    // 作品搜索、排序、分页与角色搜索（统一 180ms 防抖 + 中文输入法 IME 防误触）
    const bindDebouncedInput = (el, fn, getT, setT) => {
      if (!el) return;
      let composing = false;
      el.addEventListener('compositionstart', () => { composing = true; });
      el.addEventListener('compositionend', () => {
        composing = false;
        if (getT()) clearTimeout(getT());
        setT(setTimeout(fn, 80));
      });
      el.addEventListener('input', () => {
        if (composing) return;
        if (getT()) clearTimeout(getT());
        setT(setTimeout(fn, 180));
      });
    };

    bindDebouncedInput(
      modal.querySelector('#fg_work_search'),
      () => { workPage = 1; renderWorkChips(); },
      () => workSearchTimer,
      (t) => { workSearchTimer = t; }
    );
    bindDebouncedInput(
      modal.querySelector('#fg_char_search'),
      () => { charPage = 1; renderCharList(); },
      () => charSearchTimer,
      (t) => { charSearchTimer = t; }
    );
    bindDebouncedInput(
      modal.querySelector('#fg_blocked_search'),
      () => { updatePanelUI(); },
      () => blkSearchTimer,
      (t) => { blkSearchTimer = t; }
    );

    modal.querySelector('#fg_work_sort').addEventListener('change', (e) => { workSortMode = e.target.value; workPage = 1; renderWorkChips(); });
    modal.querySelector('#fg_work_region')?.addEventListener('change', (e) => {
      selectedRegion = e.target.value || 'all';
      selectedFranchiseId = '';
      workPage = 1;
      renderWorkChips(false);
    });
    modal.querySelector('#fg_work_era')?.addEventListener('change', (e) => {
      selectedEra = e.target.value || 'all';
      selectedFranchiseId = '';
      workPage = 1;
      renderWorkChips(false);
    });
    const onTraitFilterChange = async () => {
      selectedCharGender = modal.querySelector('#fg_char_gender')?.value || 'all';
      selectedCharHair = Number(modal.querySelector('#fg_char_hair')?.value) || 0;
      selectedCharEye = Number(modal.querySelector('#fg_char_eye')?.value) || 0;
      const hasAny = selectedCharGender !== 'all' || selectedCharHair !== 0 || selectedCharEye !== 0;
      const rstBtn = modal.querySelector('#fg_char_trait_reset');
      if (rstBtn) rstBtn.style.display = hasAny ? 'inline-block' : 'none';
      charPage = 1;
      if (hasAny && !traitsHydrated) {
        const box = modal.querySelector('#fg_char_list');
        if (box) box.innerHTML = '<div class="fg-muted">正在从本地分片加载外貌特征索引（首次约 0.2 秒）...</div>';
        await hydrateTraitsFromChunksIfNeeded();
      }
      renderCharList();
    };
    modal.querySelector('#fg_char_gender')?.addEventListener('change', onTraitFilterChange);
    modal.querySelector('#fg_char_hair')?.addEventListener('change', onTraitFilterChange);
    modal.querySelector('#fg_char_eye')?.addEventListener('change', onTraitFilterChange);
    modal.querySelector('#fg_char_trait_reset')?.addEventListener('click', () => {
      const gEl = modal.querySelector('#fg_char_gender'); if (gEl) gEl.value = 'all';
      const hEl = modal.querySelector('#fg_char_hair'); if (hEl) hEl.value = '0';
      const eEl = modal.querySelector('#fg_char_eye'); if (eEl) eEl.value = '0';
      onTraitFilterChange();
    });
    modal.querySelector('#fg_franchise_back')?.addEventListener('click', () => {
      selectedFranchiseId = '';
      workPage = 1;
      renderWorkChips(false);
    });
    modal.querySelector('#fg_work_prev').addEventListener('click', () => { if (workPage > 1) { workPage--; renderWorkChips(true); } });
    modal.querySelector('#fg_work_next').addEventListener('click', () => { workPage++; renderWorkChips(true); });
    modal.querySelector('#fg_fold_skins_btn')?.addEventListener('click', () => {
      foldSkinsMode = !foldSkinsMode;
      expandedPersonaKeys.clear();
      charPage = 1;
      renderCharList();
    });
    modal.querySelector('#fg_taxonomy_bar')?.addEventListener('click', (ev) => {
      const dimBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-tax-dim]') : null;
      if (dimBtn) {
        selectedFacetIdx = Number(dimBtn.getAttribute('data-tax-dim')) || 0;
        selectedFacetGroup = 'all';
        charPage = 1;
        renderCharList();
        return;
      }
      const pill = ev.target && ev.target.closest ? ev.target.closest('button[data-tax-group]') : null;
      if (pill) {
        selectedFacetGroup = pill.getAttribute('data-tax-group') || 'all';
        charPage = 1;
        renderCharList();
      }
    });
    modal.querySelector('#fg_char_search_btn').addEventListener('click', () => { charPage = 1; renderCharList(); });
    modal.querySelector('#fg_char_search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { charPage = 1; renderCharList(); } });
    modal.querySelector('#fg_char_prev').addEventListener('click', () => { if (charPage > 1) { charPage--; renderCharList(); } });
    modal.querySelector('#fg_char_next').addEventListener('click', () => { charPage++; renderCharList(); });
    modal.querySelector('#fg_clear_blocks_card').addEventListener('click', () => {
      if (cfg.blockedIds.length > 0) snapshotBatchUndo(`恢复全部屏蔽(${cfg.blockedIds.length}人)`);
      cfg.blockedIds = [];
      blockedBatchMode = false;
      blockedSelIds.clear();
      saveCfg();
      runSync(true, '恢复全部屏蔽');
    });

    // 批量撤销
    modal.querySelector('#fg_batch_undo_btn').addEventListener('click', () => {
      if (!lastBatchUndo) return;
      const snap = lastBatchUndo;
      lastBatchUndo = null;
      cfg.pinnedIds = [...snap.pinnedIds];
      cfg.blockedIds = [...snap.blockedIds];
      activeSelIds.clear();
      blockedSelIds.clear();
      saveCfg();
      runSync(true, `撤销：${snap.desc}`);
      showToast(`↩ 已撤销：${snap.desc}`);
    });

    // 绿灯命中区批量管理
    modal.querySelector('#fg_active_batch_btn').addEventListener('click', () => {
      activeBatchMode = !activeBatchMode;
      activeSelIds.clear();
      const ad = modal.querySelector('#fg_active_detail');
      if (ad) { ad.style.display = 'none'; ad.removeAttribute('data-idx'); }
      updatePanelUI();
    });
    modal.querySelector('#fg_active_batch_done').addEventListener('click', () => {
      activeBatchMode = false;
      activeSelIds.clear();
      updatePanelUI();
    });
    modal.querySelector('#fg_active_sel_all').addEventListener('click', () => {
      const allCids = lastMatched.map((m) => m.cid || recordIds[m.idx]).filter(Boolean);
      const allSelected = allCids.length > 0 && allCids.every((c) => activeSelIds.has(c));
      if (allSelected) activeSelIds.clear();
      else allCids.forEach((c) => activeSelIds.add(c));
      updatePanelUI();
    });
    modal.querySelector('#fg_active_blk_sel').addEventListener('click', () => {
      if (activeSelIds.size === 0) return;
      const targets = lastMatched.filter((m) => activeSelIds.has(m.cid || recordIds[m.idx]));
      if (targets.length === 0) return;
      snapshotBatchUndo(`批量屏蔽/移出 ${targets.length} 人`);
      let blkAdded = 0;
      let pinRemoved = 0;
      for (const item of targets) {
        const cid = item.cid || recordIds[item.idx];
        if (!cid) continue;
        if (item.pinned) {
          cfg.pinnedIds = cfg.pinnedIds.filter((x) => x !== cid);
          pinRemoved++;
        } else {
          if (!cfg.blockedIds.includes(cid)) cfg.blockedIds.push(cid);
          blkAdded++;
        }
      }
      activeSelIds.clear();
      activeBatchMode = false;
      saveCfg();
      runSync(true, `批量屏蔽 ${blkAdded} 人${pinRemoved ? ` / 移出手动 ${pinRemoved} 人` : ''}`);
    });
    modal.querySelector('#fg_active_keep_sel').addEventListener('click', () => {
      const keepSet = new Set(activeSelIds);
      const toDrop = lastMatched.filter((m) => !keepSet.has(m.cid || recordIds[m.idx]));
      if (keepSet.size === 0 || toDrop.length === 0) return;
      snapshotBatchUndo(`只留 ${keepSet.size} 人（屏蔽其余 ${toDrop.length} 人）`);
      for (const item of toDrop) {
        const cid = item.cid || recordIds[item.idx];
        if (!cid) continue;
        if (item.pinned) {
          cfg.pinnedIds = cfg.pinnedIds.filter((x) => x !== cid);
        } else if (!cfg.blockedIds.includes(cid)) {
          cfg.blockedIds.push(cid);
        }
      }
      activeSelIds.clear();
      activeBatchMode = false;
      saveCfg();
      runSync(true, `只留 ${keepSet.size} 人，批量屏蔽 ${toDrop.length} 人`);
    });

    // 屏蔽名单区批量恢复 + 本楼命中一键恢复/选中
    modal.querySelector('#fg_blk_batch_btn').addEventListener('click', () => {
      blockedBatchMode = !blockedBatchMode;
      blockedSelIds.clear();
      updatePanelUI();
    });
    modal.querySelector('#fg_blk_batch_done').addEventListener('click', () => {
      blockedBatchMode = false;
      blockedSelIds.clear();
      updatePanelUI();
    });
    modal.querySelector('#fg_blk_floor_btn').addEventListener('click', () => {
      const floorCids = lastBlockedFloorHits.map((h) => h.cid).filter((c) => cfg.blockedIds.includes(c));
      if (floorCids.length === 0) return;
      if (blockedBatchMode) {
        floorCids.forEach((c) => blockedSelIds.add(c));
        updatePanelUI();
        return;
      }
      snapshotBatchUndo(`恢复本楼命中 ${floorCids.length} 人`);
      const fSet = new Set(floorCids);
      cfg.blockedIds = cfg.blockedIds.filter((x) => !fSet.has(x));
      floorCids.forEach((c) => blockedSelIds.delete(c));
      saveCfg();
      runSync(true, `恢复本楼命中 ${floorCids.length} 人`);
    });
    modal.querySelector('#fg_blk_sel_floor').addEventListener('click', () => {
      const floorCids = lastBlockedFloorHits.map((h) => h.cid).filter((c) => cfg.blockedIds.includes(c));
      if (floorCids.length === 0) return;
      const allSel = floorCids.every((c) => blockedSelIds.has(c));
      if (allSel) floorCids.forEach((c) => blockedSelIds.delete(c));
      else floorCids.forEach((c) => blockedSelIds.add(c));
      updatePanelUI();
    });
    modal.querySelector('#fg_blk_sel_vis').addEventListener('click', () => {
      const visAttr = modal.querySelector('#fg_blk_sel_vis').getAttribute('data-vis-ids') || '';
      const visIds = visAttr ? visAttr.split('\n').filter(Boolean) : [];
      if (visIds.length === 0) return;
      const allSel = visIds.every((c) => blockedSelIds.has(c));
      if (allSel) visIds.forEach((c) => blockedSelIds.delete(c));
      else visIds.forEach((c) => blockedSelIds.add(c));
      updatePanelUI();
    });
    modal.querySelector('#fg_blk_restore_sel').addEventListener('click', () => {
      const toRestore = cfg.blockedIds.filter((c) => blockedSelIds.has(c));
      if (toRestore.length === 0) return;
      snapshotBatchUndo(`批量恢复 ${toRestore.length} 人`);
      const rSet = new Set(toRestore);
      cfg.blockedIds = cfg.blockedIds.filter((c) => !rSet.has(c));
      blockedSelIds.clear();
      if (cfg.blockedIds.length === 0) blockedBatchMode = false;
      saveCfg();
      runSync(true, `批量恢复 ${toRestore.length} 人`);
    });

    modal.querySelector('#fg_scope_clear').addEventListener('click', () => {
      cfg.scopeWorks = [];
      saveCfg();
      runSync(true, '恢复全库扫描');
      renderWorkChips();
      renderCharList();
    });

    modal.querySelector('#fg_toggle_scope_btn').addEventListener('click', () => {
      if (!selectedWorkTag) return;
      if (cfg.scopeWorks.includes(selectedWorkTag)) {
        cfg.scopeWorks = cfg.scopeWorks.filter((w) => w !== selectedWorkTag);
      } else {
        cfg.scopeWorks = [...cfg.scopeWorks, selectedWorkTag];
      }
      saveCfg();
      runSync(true, '变更作品作用域');
      renderWorkChips();
      renderCharList();
    });

    // 设置项
    modal.querySelector('#fg_float_mode').addEventListener('change', (e) => {
      cfg.floatMode = e.target.value; saveCfg(); updatePanelUI();
    });
    modal.querySelector('#fg_theme_sel').addEventListener('change', (e) => {
      cfg.theme = e.target.value === 'dark' ? 'dark' : 'light'; saveCfg(); updatePanelUI();
    });
    modal.querySelector('#fg_font_scale').addEventListener('change', (e) => {
      const raw = e.target.value;
      if (raw === 'auto') {
        cfg.fontScale = 'auto';
      } else {
        const v = Number(raw);
        cfg.fontScale = [0.9, 1, 1.12, 1.25].includes(v) ? v : 'auto';
      }
      saveCfg();
      updatePanelUI();
    });
    modal.querySelector('#fg_role').addEventListener('change', (e) => {
      cfg.scanRole = e.target.value === 'all' ? 'all' : 'assistant'; saveCfg(); runSync(true, '切换扫描对象');
    });
    modal.querySelector('#fg_depth').addEventListener('change', (e) => {
      cfg.scanDepth = clampInt(e.target.value, 1, 5, 1); saveCfg(); runSync(true, '修改扫描楼层');
    });
    modal.querySelector('#fg_max').addEventListener('change', (e) => {
      cfg.maxEntries = clampInt(e.target.value, 5, 30, 12); saveCfg(); runSync(true, '修改上限');
    });
    modal.querySelector('#fg_enabled').addEventListener('change', (e) => {
      cfg.enabled = e.target.checked; saveCfg(); runSync(true, '切换自动开关');
    });
    modal.querySelector('#fg_auto_select').addEventListener('change', (e) => {
      cfg.autoSelectBook = e.target.checked; saveCfg(); runSync(true, '切换智绘姬联动');
    });
    modal.querySelector('#fg_clean_text').addEventListener('change', (e) => {
      cfg.cleanText = e.target.checked; saveCfg(); runSync(true, '切换文本清洗');
    });
    modal.querySelector('#fg_skin_filter').addEventListener('change', (e) => {
      cfg.smartSkinFilter = e.target.checked; saveCfg(); runSync(true, '切换皮肤防刷屏');
    });
    modal.querySelector('#fg_skip_greeting').addEventListener('change', (e) => {
      cfg.skipGreeting = e.target.checked; saveCfg(); runSync(true, '切换跳过开场白');
    });
    modal.querySelector('#fg_toast_toggle').addEventListener('change', (e) => {
      cfg.showToast = e.target.checked; saveCfg();
    });
    modal.querySelector('#fg_clear_pins').addEventListener('click', () => {
      cfg.pinnedIds = []; saveCfg(); runSync(true, '清空手动');
    });
    modal.querySelector('#fg_clear_blocks').addEventListener('click', () => {
      if (cfg.blockedIds.length > 0) snapshotBatchUndo(`恢复全部屏蔽(${cfg.blockedIds.length}人)`);
      cfg.blockedIds = []; blockedBatchMode = false; blockedSelIds.clear(); saveCfg(); runSync(true, '恢复全部屏蔽');
    });

    modal.querySelector('#fg_test_run').addEventListener('click', () => {
      const raw = modal.querySelector('#fg_test_input').value || '';
      const statEl = modal.querySelector('#fg_test_stat');
      const outEl = modal.querySelector('#fg_test_out');
      if (records.length === 0) { statEl.textContent = '请先导入数据包'; return; }
      const t0 = Date.now();
      const cleaned = cfg.cleanText ? cleanTavernText(raw) : raw;
      const hits = scanTextForMatches(cleaned);
      statEl.textContent = `耗时 ${Date.now() - t0}ms · 清洗后 ${cleaned.length} 字 · 命中 ${hits.length} 人`;
      outEl.style.display = 'block';
      const hitLine = hits.length > 0
        ? hits.slice(0, 15).map((h) => {
            const ti = describeCharTriggerInfo(h.idx);
            const secStr = ti && ti.sec.length > 0 ? ` | 辅助:${ti.sec.slice(0, 4).join('/')}` : ' | 无辅助词限制';
            const dpStr = ti && ti.directPassKeys.length > 0 ? ' [全名直通]' : '';
            return `${h.name}${dpStr}\n  本次命中: ${h.matchedKeys.join(' / ')}\n  全部触发词: ${ti ? ti.keys.join(' / ') : ''}${secStr}`;
          }).join('\n')
        : '（未命中）';
      outEl.textContent = `【命中结果】\n${hitLine}\n\n【清洗后正文】\n${cleaned}`;
    });

    
    const buildPerfReport = () => {
      const mem = (topWin.performance && topWin.performance.memory)
        ? `${(topWin.performance.memory.usedJSHeapSize / 1048576).toFixed(1)}MB / ${(topWin.performance.memory.totalJSHeapSize / 1048576).toFixed(1)}MB`
        : '浏览器未开放 memory API';
      const domNodes = topDoc.getElementsByTagName('*').length;
      const modalNodes = modal.getElementsByTagName('*').length;
      const ua = (navigator.userAgent || '').slice(0, 90);
      return [
        `【同人图鉴 ${SCRIPT_VERSION} 性能诊断报告】`,
        `词库规模：${records.length} 人 / ${workCatalog.length} 作品 / ${outfits.length} 服装`,
        `隔离模式：${isHotSplitMode ? '冷热分离(IDB分片)' : '兼容模式'} + ${scanWorkerReady ? 'Web Worker独立线程' : '主线程兜底'}（正文缓存 ${contentCache.size} 条）`,
        `设备环境：${topWin.innerWidth}x${topWin.innerHeight} dpr=${topWin.devicePixelRatio || 1} | TT酒馆=${isTauriTavern}`,
        `页面总DOM节点：${domNodes}（图鉴面板仅占 ${modalNodes}）`,
        `JS 堆内存：${mem}`,
        `1) 启动 IndexedDB 读取：${perfStats.idbLoadMs} ms`,
        `2) 索引构建 buildIndex：${perfStats.buildIndexMs} ms（${perfStats.buildPhases || '-'}）`,
        `3) 角色搜索表懒构建：${perfStats.haystackMs} ms（${searchHaystackBuilt ? '已构建' : '尚未触发'}）`,
        `4) 作品页全绘 / 翻页 / 角色页：${perfStats.lastWorkRenderMs} ms / ${perfStats.lastWorkPageMs} ms / ${perfStats.lastCharRenderMs} ms`,
        `5) 正文扫描 scanText：${perfStats.lastScanMs} ms（候选 ${perfStats.lastScanCandidates} 人）`,
        `6) 实时帧率 FPS：${perfStats.fpsNow || '-'} fps（最低 ${perfStats.fpsMin < 999 ? perfStats.fpsMin : '-'} | 最大单帧 ${perfStats.maxFrameMs.toFixed(1)} ms | >16.7ms掉帧 ${perfStats.drop16} | >33ms卡顿 ${perfStats.drop33} | LongTask ${perfStats.longTasks}）`,
        `UA：${ua}`,
      ].join('\n');
    };
    const updatePerfHud = () => {
      const hud = modal.querySelector('#fg_perf_hud');
      if (!hud) return;
      if (!perfStats.fpsActive) { hud.style.display = 'none'; return; }
      hud.style.display = 'block';
      hud.textContent = `⚡ ${perfStats.fpsNow || '-'}fps · 作品${perfStats.lastWorkPageMs || perfStats.lastWorkRenderMs}ms · 角色${perfStats.lastCharRenderMs}ms · 扫描${perfStats.lastScanMs}ms`;
    };
    const updatePerfOut = () => {
      const out = modal.querySelector('#fg_perf_out');
      if (out) out.textContent = buildPerfReport();
      updatePerfHud();
    };
    const fpsBtn = modal.querySelector('#fg_perf_fps_btn');
    if (fpsBtn) {
      fpsBtn.addEventListener('click', () => {
        if (perfStats.fpsActive) {
          perfStats.fpsActive = false;
          if (perfStats.fpsRafId) (topWin.cancelAnimationFrame || cancelAnimationFrame)(perfStats.fpsRafId);
          perfStats.fpsRafId = 0;
          fpsBtn.textContent = '开启实时 FPS 监测';
          fpsBtn.className = 'fg-btn sm sec';
          updatePerfOut();
          return;
        }
        perfStats.fpsActive = true;
        perfStats.fpsMin = 999;
        perfStats.maxFrameMs = 0;
        perfStats.drop16 = 0;
        perfStats.drop33 = 0;
        fpsBtn.textContent = '⏹ 停止 FPS 监测';
        fpsBtn.className = 'fg-btn sm danger';
        let lastT = performance.now();
        let frames = 0;
        let winStart = lastT;
        const tick = (now) => {
          if (!perfStats.fpsActive) return;
          const dt = now - lastT;
          lastT = now;
          if (dt > perfStats.maxFrameMs && dt < 2000) perfStats.maxFrameMs = dt;
          if (dt > 16.7) perfStats.drop16++;
          if (dt > 33.3) perfStats.drop33++;
          frames++;
          if (now - winStart >= 500) {
            const fps = Math.round((frames * 1000) / (now - winStart));
            perfStats.fpsNow = fps;
            if (fps > 0 && fps < perfStats.fpsMin) perfStats.fpsMin = fps;
            frames = 0;
            winStart = now;
            updatePerfOut();
          }
          perfStats.fpsRafId = (topWin.requestAnimationFrame || requestAnimationFrame)(tick);
        };
        perfStats.fpsRafId = (topWin.requestAnimationFrame || requestAnimationFrame)(tick);
      });
    }
    const benchBtn = modal.querySelector('#fg_perf_bench_btn');
    if (benchBtn) {
      benchBtn.addEventListener('click', () => {
        const sample = '午后的阳光洒进甜品店，帆羽来爱和Cure Arcana、天手让叶、涅安、真中啦啦、桃山未来正在聊天，泳装少女与私服路人走过。'.repeat(12);
        const s0 = performance.now();
        scanTextForMatches(sample);
        perfStats.lastScanMs = Number((performance.now() - s0).toFixed(2));
        renderWorkChips(false);
        renderWorkChips(true);
        ensureSearchHaystack();
        updatePerfOut();
        showToast('⚡ 性能压测完成，可点击「复制诊断报告」发给我分析');
      });
    }
    const copyPerfBtn = modal.querySelector('#fg_perf_copy_btn');
    if (copyPerfBtn) {
      copyPerfBtn.addEventListener('click', async () => {
        const txt = buildPerfReport();
        updatePerfOut();
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(txt);
            showToast('📋 已复制性能诊断报告');
            return;
          }
        } catch {}
        showToast('已刷新下方报告，请长按全选复制');
      });
    }
    
    // -------------------- DIY 词库编辑与自建角色弹窗逻辑 --------------------
    let diyEditMode = 'new';
    let diyTargetCid = '';
    let diyTargetIdx = -1;
    let diyContentLoading = false;
    let diyLoadSeq = 0;
    const diyOv = modal.querySelector('#fg_diy_overlay');
    const diyTitle = modal.querySelector('#fg_diy_title');
    const diyNameEl = modal.querySelector('#fg_diy_name');
    const diyWorkWrap = modal.querySelector('#fg_diy_work_wrap');
    const diyWorkEl = modal.querySelector('#fg_diy_work');
    const diyKeysEl = modal.querySelector('#fg_diy_keys');
    const diySecEl = modal.querySelector('#fg_diy_sec');
    const diyContentEl = modal.querySelector('#fg_diy_content');
    const diyResetBtn = modal.querySelector('#fg_diy_reset');
    const closeDiy = () => { if (diyOv) diyOv.style.display = 'none'; };
    const splitCsv = (s) => String(s || '').split(/[,，\n]+/).map((x) => x.trim()).filter(Boolean);

    openDiyEditor = async (idx = -1) => {
      if (!diyOv) return;
      if (idx >= 0 && records[idx]) {
        const rec = records[idx];
        const cid = recordIds[idx];
        diyTargetIdx = idx;
        diyTargetCid = cid;
        const customIdx = (cfg.diyCustomChars || []).findIndex((c) => c.cid === cid);
        diyEditMode = customIdx >= 0 ? 'custom' : 'override';
        if (diyTitle) diyTitle.textContent = customIdx >= 0 ? `✏️ 编辑自建角色：${rec[0]}` : `✏️ DIY 修改角色：${rec[0]}`;
        if (diyWorkWrap) diyWorkWrap.style.display = customIdx >= 0 ? 'flex' : 'none';
        if (diyWorkEl) diyWorkEl.value = customIdx >= 0 ? (cfg.diyCustomChars[customIdx].workCn || '我的 DIY 自建') : '';
        if (diyNameEl) diyNameEl.value = String(rec[0] || '');
        if (diyKeysEl) diyKeysEl.value = (Array.isArray(rec[1]) ? rec[1] : []).join(', ');
        if (diySecEl) diySecEl.value = (Array.isArray(rec[2]) ? rec[2] : []).join(', ');
        if (diyResetBtn) {
          const hasOv = Boolean(cfg.diyOverrides && cfg.diyOverrides[cid]);
          diyResetBtn.style.display = (customIdx >= 0 || hasOv) ? 'inline-block' : 'none';
          diyResetBtn.textContent = customIdx >= 0 ? '🗑 删除此自建角色' : '↩ 恢复原版';
        }
        const saveBtnEl = modal.querySelector('#fg_diy_save');
        const seq = ++diyLoadSeq;
        diyContentLoading = true;
        if (saveBtnEl) { saveBtnEl.disabled = true; saveBtnEl.textContent = '读取正文中...'; }
        if (diyContentEl) { diyContentEl.disabled = true; diyContentEl.value = ''; diyContentEl.placeholder = '正在从本地分片读取角色正文...'; }
        diyOv.style.display = 'flex';
        const cm = await fetchCharContentsByIndices([idx]);
        if (seq !== diyLoadSeq) return;
        diyContentLoading = false;
        if (diyContentEl) { diyContentEl.disabled = false; diyContentEl.value = cm.get(idx) || String(rec[3] || ''); }
        if (saveBtnEl) { saveBtnEl.disabled = false; saveBtnEl.textContent = '💾 保存并立即生效'; }
      } else {
        diyLoadSeq++;
        diyContentLoading = false;
        const saveBtnEl = modal.querySelector('#fg_diy_save');
        if (saveBtnEl) { saveBtnEl.disabled = false; saveBtnEl.textContent = '💾 保存并立即生效'; }
        if (diyContentEl) diyContentEl.disabled = false;
        diyEditMode = 'new';
        diyTargetIdx = -1;
        diyTargetCid = '';
        if (diyTitle) diyTitle.textContent = '＋ 新建 DIY 自定义角色 / OC';
        if (diyWorkWrap) diyWorkWrap.style.display = 'flex';
        if (diyWorkEl) diyWorkEl.value = '我的 DIY 自建';
        if (diyNameEl) diyNameEl.value = '';
        if (diyKeysEl) diyKeysEl.value = '';
        if (diySecEl) diySecEl.value = '';
        if (diyContentEl) diyContentEl.value = '';
        if (diyResetBtn) diyResetBtn.style.display = 'none';
        diyOv.style.display = 'flex';
      }
    };

    modal.querySelector('#fg_diy_new_btn')?.addEventListener('click', () => openDiyEditor(-1));
    modal.querySelector('#fg_diy_close')?.addEventListener('click', closeDiy);
    modal.querySelector('#fg_diy_cancel')?.addEventListener('click', closeDiy);
    modal.querySelector('#fg_diy_save')?.addEventListener('click', () => {
      if (diyContentLoading) { showToast('角色正文仍在读取中，请稍候片刻再保存', true); return; }
      const name = (diyNameEl ? diyNameEl.value : '').trim();
      if (!name) { showToast('请填写角色显示名', true); return; }
      const keys = splitCsv(diyKeysEl ? diyKeysEl.value : '');
      const sec = splitCsv(diySecEl ? diySecEl.value : '');
      const content = (diyContentEl ? diyContentEl.value : '').trim();
      const finalKeys = keys.length > 0 ? keys : [name];
      let prevOv = undefined;
      let hasPrevOv = false;
      let prevCustomIdx = -1;
      let prevCustomObj = null;
      if (diyEditMode === 'override' && diyTargetCid) {
        if (!cfg.diyOverrides || typeof cfg.diyOverrides !== 'object') cfg.diyOverrides = {};
        hasPrevOv = Object.prototype.hasOwnProperty.call(cfg.diyOverrides, diyTargetCid);
        prevOv = hasPrevOv ? cfg.diyOverrides[diyTargetCid] : undefined;
        cfg.diyOverrides[diyTargetCid] = { name, keys: finalKeys, sec, content };
      } else if (diyEditMode === 'custom' && diyTargetCid) {
        const workCn = (diyWorkEl ? diyWorkEl.value : '').trim() || '我的 DIY 自建';
        prevCustomIdx = (cfg.diyCustomChars || []).findIndex((c) => c.cid === diyTargetCid);
        if (prevCustomIdx >= 0) {
          prevCustomObj = cfg.diyCustomChars[prevCustomIdx];
          cfg.diyCustomChars[prevCustomIdx] = { ...prevCustomObj, name, workCn, keys: finalKeys, sec, content };
        }
      } else {
        const workCn = (diyWorkEl ? diyWorkEl.value : '').trim() || '我的 DIY 自建';
        const wtag = workCn === '我的 DIY 自建' ? 'diy_custom' : `diy_${normName(workCn) || 'custom'}`;
        const cid = `diy_${Date.now().toString(36)}::${normName(name)}`;
        const finalContent = content || `${name}，角色的tag是${normName(name)}，作品名是${wtag}。`;
        if (!Array.isArray(cfg.diyCustomChars)) cfg.diyCustomChars = [];
        cfg.diyCustomChars.push({ cid, name, workCn, wtag, keys: finalKeys, sec, content: finalContent });
      }
      if (!saveCfg()) {
        if (diyEditMode === 'override' && diyTargetCid && cfg.diyOverrides) {
          if (hasPrevOv) cfg.diyOverrides[diyTargetCid] = prevOv;
          else delete cfg.diyOverrides[diyTargetCid];
        } else if (diyEditMode === 'custom' && prevCustomIdx >= 0 && prevCustomObj) {
          cfg.diyCustomChars[prevCustomIdx] = prevCustomObj;
        } else if (diyEditMode === 'new' && Array.isArray(cfg.diyCustomChars)) {
          cfg.diyCustomChars.pop();
        }
        showToast('本地存储空间已满，DIY 保存失败（已保留原有配置）', true);
        return;
      }
      buildIndex(lastLoadedPackRef || { version: 'diy-only', count: 0, volumes: [], records: [], workMeta: {}, outfits: [] });
      closeDiy();
      renderWorkChips(false);
      const hasActiveTrait = selectedCharGender !== 'all' || selectedCharHair !== 0 || selectedCharEye !== 0;
      if (hasActiveTrait && !traitsHydrated) {
        hydrateTraitsFromChunksIfNeeded().then(() => renderCharList());
      } else {
        renderCharList();
      }
      updatePanelUI(true);
      lastSyncSig = '';
      runSync(true, `DIY 保存 ${name}`);
      showToast(`✅ 已保存 DIY 词条「${name}」（云端更新不丢失）`);
    });
    diyResetBtn?.addEventListener('click', () => {
      const prevCustom = Array.isArray(cfg.diyCustomChars) ? cfg.diyCustomChars.slice() : [];
      const prevOvVal = (cfg.diyOverrides && Object.prototype.hasOwnProperty.call(cfg.diyOverrides, diyTargetCid)) ? cfg.diyOverrides[diyTargetCid] : undefined;
      const hadPrevOv = prevOvVal !== undefined;
      if (diyEditMode === 'custom' && diyTargetCid) {
        cfg.diyCustomChars = prevCustom.filter((c) => c.cid !== diyTargetCid);
      } else if (diyEditMode === 'override' && diyTargetCid && cfg.diyOverrides) {
        delete cfg.diyOverrides[diyTargetCid];
      }
      if (!saveCfg()) {
        cfg.diyCustomChars = prevCustom;
        if (hadPrevOv && cfg.diyOverrides) cfg.diyOverrides[diyTargetCid] = prevOvVal;
        showToast('本地存储空间已满，操作失败（已保留原配置）', true);
        return;
      }
      if (diyEditMode === 'custom') showToast('🗑 已删除该自建 DIY 角色');
      else if (diyEditMode === 'override') { contentCache.delete(diyTargetIdx); showToast('↩ 已恢复该角色原版数据'); }
      buildIndex(lastLoadedPackRef || { version: 'diy-only', count: 0, volumes: [], records: [], workMeta: {}, outfits: [] });
      closeDiy();
      renderWorkChips(false);
      const hasActiveTrait = selectedCharGender !== 'all' || selectedCharHair !== 0 || selectedCharEye !== 0;
      if (hasActiveTrait && !traitsHydrated) {
        hydrateTraitsFromChunksIfNeeded().then(() => renderCharList());
      } else {
        renderCharList();
      }
      updatePanelUI(true);
      lastSyncSig = '';
      runSync(true, 'DIY 恢复原版');
    });

    modal.querySelector('#fg_clear_db').addEventListener('click', () => withImportLock(async () => {
      await clearPackFromDB();
      lastLoadedPackRef = { version: 'empty', count: 0, volumes: [], records: [], workMeta: {}, outfits: [] };
      selectedWorkTag = ''; selectedFranchiseId = ''; selectedCat = 'all'; selectedSub = 'all'; selectedRegion = 'all'; selectedEra = 'all'; selectedFacetIdx = 0; selectedFacetGroup = 'all'; taxonomyCompileCache.clear(); expandedPersonaKeys.clear(); worksViewMode = 'dir'; workPage = 1; charPage = 1;
      const regEl = modal.querySelector('#fg_work_region'); if (regEl) regEl.value = 'all';
      const eraEl = modal.querySelector('#fg_work_era'); if (eraEl) eraEl.value = 'all';
      resetCharTraitControls();
      syncWorksViewMode();
      lastMatched = []; lastMatchedOutfits = []; lastBlockedFloorHits = []; lastBatchUndo = null; activeBatchMode = false; blockedBatchMode = false; activeSelIds.clear(); blockedSelIds.clear(); lastSyncSig = ''; cfg.pinnedIds = []; cfg.scopeWorks = [];
      saveCfg();
      // 若仍保留了 DIY 自建角色，buildIndex 会自动为其重建完整索引；否则干净归零
      chatSessionEpoch++;
      buildIndex(lastLoadedPackRef);
      updatePanelUI(true);
      renderWorkChips(); renderCharList();
      let waitGuard = 0;
      while (syncing && !isDestroyed && waitGuard < 200) {
        waitGuard++;
        await new Promise((r) => setTimeout(r, 25));
      }
      const msgEl = modal.querySelector('#fg_import_msg');
      if (syncing) {
        pendingResync = true;
        pendingForce = true;
        pendingReason = '清空词库';
        if (msgEl) msgEl.textContent = '本地词库已清空，但世界书同步仍在响应中；待当前同步结束后将自动清空旧条目，请稍候再刷新。';
        showToast('⚠️ 本地词库已清空，世界书仍在同步中，请稍候再刷新', true);
      } else {
        await runSync(true, '清空词库');
        if (msgEl) msgEl.textContent = '已彻底清空本地 IndexedDB 词库与全部内存缓存。';
        showToast('已彻底清空本地词库');
      }
    }));

    updatePanelUI();
  }

  function getFilteredSortedWorks(q = '') {
    const cacheKey = `${selectedCat}|${selectedSub}|${selectedRegion}|${selectedEra}|${workSortMode}|${q}`;
    if (cacheKey === workFilterCacheKey) return workFilterCacheList;
    let list = workCatalog;
    if (selectedCat !== 'all') list = list.filter((w) => w.cat === selectedCat);
    if (selectedSub !== 'all') list = list.filter((w) => w.sub === selectedSub);
    if (selectedRegion !== 'all') list = list.filter((w) => w.region === selectedRegion);
    if (selectedEra !== 'all') {
      if (selectedEra.startsWith('y:')) {
        const targetYear = Number(selectedEra.slice(2)) || 0;
        list = list.filter((w) => w.year === targetYear);
      } else {
        list = list.filter((w) => w.era === selectedEra);
      }
    }
    if (q) list = list.filter((w) => w.searchStr.includes(q));
    const arr = [...list];
    if (workSortMode === 'year_desc') {
      arr.sort((a, b) => {
        if (a.year && b.year) return b.year - a.year || b.count - a.count;
        if (a.year) return -1;
        if (b.year) return 1;
        return b.count - a.count || a.wtag.localeCompare(b.wtag);
      });
    } else if (workSortMode === 'year_asc') {
      arr.sort((a, b) => {
        if (a.year && b.year) return a.year - b.year || b.count - a.count;
        if (a.year) return -1;
        if (b.year) return 1;
        return b.count - a.count || a.wtag.localeCompare(b.wtag);
      });
    } else {
      arr.sort((a, b) => b.count - a.count || a.wtag.localeCompare(b.wtag));
    }
    workFilterCacheKey = cacheKey;
    workFilterCacheList = arr;
    return arr;
  }

  function renderWorkChips(pageOnly = false) {
    const __rwT0 = performance.now();
    const modal = topDoc.getElementById(MODAL_ID);
    if (!modal) return;

    if (!pageOnly) {
      const clearBtn = modal.querySelector('#fg_scope_clear');
      if (clearBtn) clearBtn.style.display = cfg.scopeWorks.length > 0 ? 'inline-block' : 'none';

      // 动态刷新年代/具体年份下拉项（带每年的作品数量）
      const eraSel = modal.querySelector('#fg_work_era');
      if (eraSel && eraSel.getAttribute('data-ver') !== String(indexVersion)) {
        eraSel.setAttribute('data-ver', String(indexVersion));
        const yrCounts = new Map();
        const eraCounts = { '2020s': 0, '2010s': 0, '2000s': 0, '1990s': 0, 'pre1990': 0, 'unknown': 0 };
        for (let i = 0; i < workCatalog.length; i++) {
          const w = workCatalog[i];
          eraCounts[w.era] = (eraCounts[w.era] || 0) + 1;
          if (w.year && w.year >= 1900) yrCounts.set(w.year, (yrCounts.get(w.year) || 0) + 1);
        }
        const sortedYears = Array.from(yrCounts.entries()).sort((a, b) => b[0] - a[0]);
        const eraOpts = [
          `<option value="all">📅 全部年代</option>`,
          `<optgroup label="按年代段">`,
          `<option value="2020s">2020s (2020+) · ${eraCounts['2020s']}部</option>`,
          `<option value="2010s">2010s (2010-19) · ${eraCounts['2010s']}部</option>`,
          `<option value="2000s">2000s (2000-09) · ${eraCounts['2000s']}部</option>`,
          `<option value="1990s">90年代 (1990-99) · ${eraCounts['1990s']}部</option>`,
          `<option value="pre1990">80年代及更早 · ${eraCounts['pre1990']}部</option>`,
          `<option value="unknown">待补年份 · ${eraCounts['unknown']}部</option>`,
          `</optgroup>`,
        ];
        if (sortedYears.length > 0) {
          eraOpts.push(`<optgroup label="按具体年份">`);
          for (let y = 0; y < sortedYears.length; y++) {
            const [yr, cnt] = sortedYears[y];
            eraOpts.push(`<option value="y:${yr}">${yr}年 · ${cnt}部</option>`);
          }
          eraOpts.push(`</optgroup>`);
        }
        eraSel.innerHTML = eraOpts.join('');
        eraSel.value = selectedEra;
        if (eraSel.value !== selectedEra) { selectedEra = 'all'; eraSel.value = 'all'; }
      }

      // 1) 4等分大类栏：全部 / 游戏 / 动漫 / 其他（永不折行）
      const catBar = modal.querySelector('#fg_cat_bar');
      if (catBar) {
        const cc = catCountsCache;
        const cats = [
          ['all', '全部', cc.all],
          ['game', '🎮游戏', cc.game],
          ['acg', '🎬动漫', cc.acg],
          ['other', '🧩其他', cc.other],
        ];
        const catFrag = topDoc.createDocumentFragment();
        for (const [ck, lb, ct] of cats) {
          const btn = topDoc.createElement('button');
          btn.type = 'button';
          btn.className = `fg-cat-btn${selectedCat === ck ? ' sel' : ''}`;
          btn.innerHTML = `<span class="fg-cat-lb">${lb}</span><span class="fg-cat-ct">${ct}</span>`;
          btn.addEventListener('click', () => {
            selectedCat = ck;
            selectedSub = 'all';
            selectedWorkTag = '';
            selectedFranchiseId = '';
            workPage = 1;
            charPage = 1;
            renderWorkChips(false);
            renderCharList();
          });
          catFrag.appendChild(btn);
        }
        catBar.innerHTML = '';
        catBar.appendChild(catFrag);
      }

      // 2) 横滑子风格细条
      const subBar = modal.querySelector('#fg_sub_bar');
      if (subBar) {
        if (selectedCat === 'all') {
          subBar.style.display = 'none';
          subBar.innerHTML = '';
        } else {
          subBar.style.display = 'flex';
          const subMap = new Map();
          for (let i = 0; i < workCatalog.length; i++) {
            const w = workCatalog[i];
            if (w.cat === selectedCat) subMap.set(w.sub, (subMap.get(w.sub) || 0) + 1);
          }
          const subs = [['all', '全部风格'], ...Array.from(subMap.entries()).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, `${k} ${v}`])];
          const subFrag = topDoc.createDocumentFragment();
          for (const [sk, label] of subs) {
            const s = topDoc.createElement('button');
            s.type = 'button';
            s.className = `fg-sub-pill${selectedSub === sk ? ' sel' : ''}`;
            s.textContent = label;
            s.addEventListener('click', () => {
              selectedSub = sk;
              selectedWorkTag = '';
              selectedFranchiseId = '';
              workPage = 1;
              charPage = 1;
              renderWorkChips(false);
              renderCharList();
            });
            subFrag.appendChild(s);
          }
          subBar.innerHTML = '';
          subBar.appendChild(subFrag);
        }
      }
    }

    // 3) 2列整齐作品卡片网格（支持「大系列 → 小作品 → 角色」三层目录 + 单次 innerHTML 委托，120Hz 零掉帧）
    const q = (modal.querySelector('#fg_work_search').value || '').trim().toLowerCase();
    const filtered = getFilteredSortedWorks(q);
    const fBar = modal.querySelector('#fg_franchise_bar');
    const fTitle = modal.querySelector('#fg_franchise_title');

    const dispCacheKey = `${selectedCat}|${selectedSub}|${selectedRegion}|${selectedEra}|${workSortMode}|${q}|${selectedFranchiseId}`;
    let displayItems;
    if (dispCacheKey === workDisplayCacheKey) {
      displayItems = workDisplayCacheItems;
    } else {
      displayItems = [];
      if (q) {
        if (fBar) fBar.style.display = 'none';
        for (let i = 0; i < filtered.length; i++) displayItems.push({ type: 'work', w: filtered[i] });
      } else if (selectedFranchiseId) {
        const rule = FRANCHISE_RULES.find((r) => r.id === selectedFranchiseId);
        const subWorks = filtered.filter((w) => w.franchiseId === selectedFranchiseId);
        if (subWorks.length === 0) {
          selectedFranchiseId = '';
          if (fBar) fBar.style.display = 'none';
          for (let i = 0; i < filtered.length; i++) displayItems.push({ type: 'work', w: filtered[i] });
        } else {
          if (fBar) fBar.style.display = 'flex';
          if (fTitle) fTitle.textContent = `📁 ${rule ? rule.label : selectedFranchiseId}（${subWorks.length} 部小作品）`;
          for (let i = 0; i < subWorks.length; i++) displayItems.push({ type: 'work', w: subWorks[i] });
        }
      } else {
        if (fBar) fBar.style.display = 'none';
        const fMap = new Map();
        for (let i = 0; i < filtered.length; i++) {
          const w = filtered[i];
          if (w.franchiseId) {
            let g = fMap.get(w.franchiseId);
            if (!g) {
              g = { id: w.franchiseId, label: w.franchiseLabel, works: [], totalChars: 0, maxYear: 0, sub: w.sub };
              fMap.set(w.franchiseId, g);
            }
            g.works.push(w);
            g.totalChars += w.count;
            if (w.year && w.year > g.maxYear) g.maxYear = w.year;
          }
        }
        const emittedF = new Set();
        for (let i = 0; i < filtered.length; i++) {
          const w = filtered[i];
          if (w.franchiseId) {
            const g = fMap.get(w.franchiseId);
            if (g && g.works.length >= 2) {
              if (!emittedF.has(w.franchiseId)) {
                emittedF.add(w.franchiseId);
                displayItems.push({ type: 'franchise', g });
              }
              continue;
            }
          }
          displayItems.push({ type: 'work', w });
        }
      }
      workDisplayCacheKey = dispCacheKey;
      workDisplayCacheItems = displayItems;
    }

    const totalPages = Math.max(1, Math.ceil(displayItems.length / WORK_PAGE_SIZE));
    if (workPage > totalPages) workPage = totalPages;
    if (workPage < 1) workPage = 1;

    const hd = modal.querySelector('#fg_work_header');
    if (hd) {
      hd.textContent = selectedFranchiseId && !q
        ? `系列作品（${displayItems.length} 部）`
        : `全作品目录（${filtered.length.toLocaleString()} 部）`;
    }

    const box = modal.querySelector('#fg_work_chips');
    if (!box) return;

    if (!box.getAttribute('data-fg-delegated')) {
      box.setAttribute('data-fg-delegated', '1');
      box.addEventListener('click', (ev) => {
        const card = ev.target && ev.target.closest ? ev.target.closest('.fg-work-card') : null;
        if (!card) return;
        const fid = card.getAttribute('data-franchise');
        if (fid) {
          selectedFranchiseId = fid;
          workPage = 1;
          renderWorkChips(false);
          box.scrollTop = 0;
          return;
        }
        const wt = card.getAttribute('data-wtag');
        if (!wt) return;
        selectedWorkTag = wt; selectedFacetIdx = 0; selectedFacetGroup = 'all'; expandedPersonaKeys.clear();
        worksViewMode = 'chars';
        charPage = 1;
        const dirCard = modal.querySelector('#fg_works_dir_card');
        const charCard = modal.querySelector('#fg_works_char_card');
        if (dirCard) dirCard.style.display = 'none';
        if (charCard) charCard.style.display = 'block';
        renderCharList();
      });
    }

    const slice = displayItems.slice((workPage - 1) * WORK_PAGE_SIZE, workPage * WORK_PAGE_SIZE);
    if (slice.length === 0) {
      box.innerHTML = '<div class="fg-muted" style="grid-column:1/-1;padding:12px 0;text-align:center;">没有匹配的作品</div>';
    } else {
      const scopeSet = cfg.scopeWorks.length > 0 ? new Set(cfg.scopeWorks) : null;
      const htmlParts = new Array(slice.length);
      for (let i = 0; i < slice.length; i++) {
        const item = slice[i];
        if (item.type === 'franchise') {
          const g = item.g;
          const metaStr = `${g.works.length}部作品${g.maxYear ? ` · 至${g.maxYear}` : ''}`;
          htmlParts[i] = `<button type="button" class="fg-work-card fg-franchise-card" data-franchise="${escapeHtml(g.id)}" title="${escapeHtml(`${g.label} · 点击展开 ${g.works.length} 部小作品`)}"><div class="fg-wc-name"><span class="fg-franchise-tag">系列</span>${escapeHtml(g.label)}</div><div class="fg-wc-meta"><span class="fg-wc-yr">${escapeHtml(metaStr)}</span><span class="fg-wc-cnt">${g.totalChars}人 ›</span></div></button>`;
        } else {
          const w = item.w;
          const isScoped = scopeSet ? scopeSet.has(w.wtag) : false;
          const origShort = (w.origLabel && w.origLabel.toLowerCase() !== w.cnLabel.toLowerCase()) ? w.origLabel : (w.sub || '').split('/')[0].trim();
          const badgeText = w.year ? `${w.year} · ${origShort}` : origShort;
          const titleAttr = escapeHtml(`${w.cnLabel} (${w.wtag}) · ${w.sub}${w.year ? ` · ${w.year}年` : ''}`);
          htmlParts[i] = `<button type="button" class="fg-work-card${selectedWorkTag === w.wtag ? ' sel' : ''}" data-wtag="${escapeHtml(w.wtag)}" title="${titleAttr}"><div class="fg-wc-name">${isScoped ? '🎯 ' : ''}${escapeHtml(w.cnLabel)}</div><div class="fg-wc-meta"><span class="fg-wc-yr">${escapeHtml(badgeText)}</span><span class="fg-wc-cnt">${w.count}人</span></div></button>`;
        }
      }
      box.innerHTML = htmlParts.join('');
    }
    if (pageOnly) box.scrollTop = 0;

    const pageInfo = modal.querySelector('#fg_work_page_info');
    if (pageInfo) pageInfo.textContent = `${workPage} / ${totalPages} 页`;
    const prevBtn = modal.querySelector('#fg_work_prev');
    const nextBtn = modal.querySelector('#fg_work_next');
    if (prevBtn) prevBtn.disabled = workPage <= 1;
    if (nextBtn) nextBtn.disabled = workPage >= totalPages;
    const __rwCost = Number((performance.now() - __rwT0).toFixed(2));
    if (pageOnly) perfStats.lastWorkPageMs = __rwCost; else perfStats.lastWorkRenderMs = __rwCost;
  }

  function renderCharList(preserveScroll = false) {
    const __rcT0 = performance.now();
    const modal = topDoc.getElementById(MODAL_ID);
    if (!modal) return;
    const titleEl = modal.querySelector('#fg_char_scope_title');
    const scopeBtn = modal.querySelector('#fg_toggle_scope_btn');
    const box = modal.querySelector('#fg_char_list');
    if (!box) return;

    const q = (modal.querySelector('#fg_char_search').value || '').trim().toLowerCase();
    const wObj = selectedWorkTag ? workByTag.get(selectedWorkTag) : null;

    if (wObj) {
      titleEl.textContent = `${wObj.cnLabel}（${wObj.count} 人）`;
      scopeBtn.style.display = 'inline-block';
      const scoped = cfg.scopeWorks.includes(wObj.wtag);
      scopeBtn.textContent = scoped ? '取消仅扫此作品' : '🎯 仅扫此作品';
      scopeBtn.className = scoped ? 'fg-btn sm green' : 'fg-btn sm sec';
    } else {
      titleEl.textContent = '全部作品角色（搜名字点「手动中转」）';
      scopeBtn.style.display = 'none';
    }

    if (records.length === 0) {
      const emptyPager = modal.querySelector('#fg_char_pager');
      if (emptyPager) emptyPager.style.display = 'none';
      box.innerHTML = '<div class="fg-muted">尚未导入数据包，请先到「词库设置」导入。</div>';
      return;
    }

    const pager = modal.querySelector('#fg_char_pager');
    if (q) ensureSearchHaystack();
    const gNeed = selectedCharGender !== 'all' ? Number(selectedCharGender) : 0;
    const hNeed = selectedCharHair || 0;
    const eNeed = selectedCharEye || 0;
    const hasTraitFilter = Boolean(gNeed || hNeed || eNeed);
    const matchTrait = (idx) => {
      if (!hasTraitFilter) return true;
      const m = recordTraits[idx] || 0;
      if (gNeed && (m & 3) !== gNeed) return false;
      if (hNeed && (m & hNeed) === 0) return false;
      if (eNeed && (m & eNeed) === 0) return false;
      return true;
    };
    const taxBar = modal.querySelector('#fg_taxonomy_bar');
    const foldBtn = modal.querySelector('#fg_fold_skins_btn');
    const pool = wObj ? wObj.indices : null;
    const compiledTax = (wObj && pool) ? getCompiledWorkTaxonomy(wObj.wtag, pool) : null;
    let activeFacetSet = null;
    if (taxBar) {
      if (compiledTax && compiledTax.facets.length > 0) {
        if (selectedFacetIdx >= compiledTax.facets.length) selectedFacetIdx = 0;
        const curFacet = compiledTax.facets[selectedFacetIdx];
        if (selectedFacetGroup !== 'all') {
          const gObj = curFacet.groups.find((g) => g.name === selectedFacetGroup);
          if (gObj) activeFacetSet = gObj.set;
          else selectedFacetGroup = 'all';
        }
        const barParts = [];
        if (compiledTax.facets.length > 1) {
          const nextIdx = (selectedFacetIdx + 1) % compiledTax.facets.length;
          barParts.push(`<button type="button" class="fg-tax-dim" data-tax-dim="${nextIdx}" title="点击切换细分维度">${escapeHtml(curFacet.name)} ⇄</button>`);
        } else {
          barParts.push(`<span style="font-size:11px;font-weight:700;color:var(--fg-muted);flex-shrink:0;">${escapeHtml(curFacet.name)}:</span>`);
        }
        barParts.push(`<button type="button" class="fg-tax-pill${selectedFacetGroup === 'all' ? ' active' : ''}" data-tax-group="all">全部 (${pool.length})</button>`);
        for (let gi = 0; gi < curFacet.groups.length; gi++) {
          const g = curFacet.groups[gi];
          barParts.push(`<button type="button" class="fg-tax-pill${selectedFacetGroup === g.name ? ' active' : ''}" data-tax-group="${escapeHtml(g.name)}">${escapeHtml(g.name)} · ${g.count}</button>`);
        }
        taxBar.innerHTML = barParts.join('');
        taxBar.style.display = 'flex';
      } else {
        taxBar.style.display = 'none';
        taxBar.innerHTML = '';
      }
    }
    let allFound;
    if (pool) {
      if (!q && !hasTraitFilter && !activeFacetSet) {
        allFound = pool;
      } else {
        allFound = [];
        for (let p = 0; p < pool.length; p++) {
          const idx = pool[p];
          if (activeFacetSet && !activeFacetSet.has(idx)) continue;
          if ((!q || (searchHaystack[idx] && searchHaystack[idx].includes(q))) && matchTrait(idx)) allFound.push(idx);
        }
      }
    } else if (q) {
      allFound = [];
      const seen = new Set();
      if (q.length >= 2) {
        const bucket = bigramMap.get(q.slice(0, 2));
        if (bucket) {
          for (let b = 0; b < bucket.length && allFound.length < 360; b++) {
            const idx = bucket[b];
            if (searchHaystack[idx] && searchHaystack[idx].includes(q) && matchTrait(idx)) {
              seen.add(idx);
              allFound.push(idx);
            }
          }
        }
      }
      if (allFound.length < 180) {
        for (let i = 0; i < searchHaystack.length && allFound.length < 360; i++) {
          if (!seen.has(i) && searchHaystack[i].includes(q) && matchTrait(i)) allFound.push(i);
        }
      }
    } else if (hasTraitFilter) {
      allFound = [];
      for (let i = 0; i < records.length; i++) {
        if (matchTrait(i)) allFound.push(i);
      }
    } else {
      if (pager) pager.style.display = 'none';
      box.innerHTML = '<div class="fg-muted">点上方任意作品胶囊可分页浏览该作品全部角色，或在上方输入框搜角色名 / 按性别发色瞳色组合筛选。</div>';
      return;
    }

    if (allFound.length === 0) {
      if (pager) pager.style.display = 'none';
      box.innerHTML = '<div class="fg-muted">未找到匹配角色</div>';
      return;
    }

    const canFold = Boolean(wObj || allFound.length <= 3000);
    if (foldBtn) {
      foldBtn.style.display = canFold ? 'inline-block' : 'none';
      foldBtn.textContent = foldSkinsMode ? '已折叠皮肤' : '折叠皮肤';
      foldBtn.className = foldSkinsMode ? 'fg-btn sm green' : 'fg-btn sm sec';
    }
    const useFold = Boolean(canFold && foldSkinsMode);
    const displayGroups = useFold ? foldCharIndices(allFound, wObj ? wObj.wtag : '', compiledTax) : null;
    const displayTotal = useFold ? displayGroups.length : allFound.length;

    const totalCharPages = Math.max(1, Math.ceil(displayTotal / CHAR_PAGE_SIZE));
    if (charPage > totalCharPages) charPage = totalCharPages;
    if (charPage < 1) charPage = 1;
    const startIdx = (charPage - 1) * CHAR_PAGE_SIZE;
    const endIdx = Math.min(displayTotal, startIdx + CHAR_PAGE_SIZE);

    if (pager) {
      pager.style.display = totalCharPages > 1 ? 'flex' : 'none';
      const cInfo = modal.querySelector('#fg_char_page_info');
      if (cInfo) {
        cInfo.textContent = useFold && displayTotal !== allFound.length
          ? `${charPage} / ${totalCharPages} 页 · ${displayTotal}人(${allFound.length}形态)`
          : `${charPage} / ${totalCharPages} 页 · ${allFound.length}人`;
      }
      const cp = modal.querySelector('#fg_char_prev');
      const cn = modal.querySelector('#fg_char_next');
      if (cp) cp.disabled = charPage <= 1;
      if (cn) cn.disabled = charPage >= totalCharPages;
    }

    // 单一事件委托：支持皮肤折叠展开、触发词按需构建与手动中转防抖写入
    if (!box.getAttribute('data-fg-char-delegated')) {
      box.setAttribute('data-fg-char-delegated', '1');
      box.addEventListener('click', (ev) => {
        const foldToggle = ev.target && ev.target.closest ? ev.target.closest('button[data-persona-key]') : null;
        if (foldToggle) {
          const pk = foldToggle.getAttribute('data-persona-key');
          if (pk) {
            if (expandedPersonaKeys.has(pk)) expandedPersonaKeys.delete(pk);
            else expandedPersonaKeys.add(pk);
            renderCharList(true);
          }
          return;
        }
        const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
        if (!btn) return;
        const wrap = btn.closest('.fg-item-wrap');
        const idx = Number(btn.getAttribute('data-idx'));
        if (!Number.isFinite(idx) || !records[idx]) return;
        const act = btn.getAttribute('data-act');
        if (act === 'edit') {
          if (typeof openDiyEditor === 'function') openDiyEditor(idx);
          return;
        }
        if (act === 'detail') {
          const drawer = wrap ? wrap.querySelector('.fg-kw-drawer') : null;
          if (!drawer) return;
          const isOpen = drawer.style.display !== 'none';
          if (isOpen) {
            drawer.style.display = 'none';
            btn.textContent = '触发词';
          } else {
            if (!drawer.getAttribute('data-loaded')) {
              const tInfo = describeCharTriggerInfo(idx);
              if (!tInfo.content) {
                drawer.innerHTML = '<div class="fg-muted">正在按需读取角色设定正文...</div>';
                fetchCharContentsByIndices([idx]).then((cm) => {
                  tInfo.content = cm.get(idx) || '';
                  drawer.innerHTML = buildTriggerDetailHTML(tInfo);
                  drawer.setAttribute('data-loaded', '1');
                });
              } else {
                drawer.innerHTML = buildTriggerDetailHTML(tInfo);
                drawer.setAttribute('data-loaded', '1');
              }
            }
            drawer.style.display = 'block';
            btn.textContent = '收起';
          }
          return;
        }
        const cid = recordIds[idx];
        const rec = records[idx];
        if (act === 'unblock') {
          cfg.blockedIds = cfg.blockedIds.filter((x) => x !== cid);
          saveCfg();
          const nowPinned = cfg.pinnedIds.includes(cid);
          btn.setAttribute('data-act', 'pin');
          btn.className = nowPinned ? 'fg-btn sm sec' : 'fg-btn sm green';
          btn.textContent = nowPinned ? '移出手动' : '手动中转';
          scheduleSync(120, `恢复 ${rec[0]}`);
        } else if (act === 'pin') {
          const isPinned = cfg.pinnedIds.includes(cid);
          if (isPinned) {
            cfg.pinnedIds = cfg.pinnedIds.filter((x) => x !== cid);
            btn.className = 'fg-btn sm green';
            btn.textContent = '手动中转';
          } else {
            cfg.pinnedIds.push(cid);
            btn.className = 'fg-btn sm sec';
            btn.textContent = '移出手动';
          }
          saveCfg();
          scheduleSync(120, isPinned ? '移出手动' : `手动中转 ${rec[0]}`);
        }
      });
    }

    const pinnedSet = new Set(cfg.pinnedIds);
    const blockedSet = new Set(cfg.blockedIds);
    const fixedWorkLabel = wObj ? wObj.cnLabel : '';
    const buildSingleCharCardHtml = (idx, skinBadgeHtml = '') => {
      const rec = records[idx];
      const cid = recordIds[idx];
      const pinned = pinnedSet.has(cid);
      const blocked = blockedSet.has(cid);
      const nameStr = String(rec[0] || '');
      const keys = Array.isArray(rec[1]) ? rec[1] : [];
      const sec = Array.isArray(rec[2]) ? rec[2] : [];
      const wLabel = fixedWorkLabel || ((workByTag.get(recordWorkTag[idx]) || {}).cnLabel || '');
      const keysPreview = keys.slice(0, 5).join(' / ') + (keys.length > 5 ? ` 等${keys.length}个` : '');
      const isBase = nameStr.indexOf('（') === -1 && nameStr.indexOf('(') === -1;
      let hasDirect = false;
      if (isBase && sec.length > 0) {
        for (let j = 0; j < keys.length; j++) {
          if (uniqueBaseFullNames.has(String(keys[j] || '').trim().toLowerCase())) { hasDirect = true; break; }
        }
      }
      const secPreview = sec.length === 0
        ? '无辅助词限制'
        : (hasDirect
          ? `★ 全名直通 · 辅助词：${sec.slice(0, 3).join(' / ')}${sec.length > 3 ? ` 等${sec.length}个` : ''}`
          : `需辅助词：${sec.slice(0, 3).join(' / ')}${sec.length > 3 ? ` 等${sec.length}个` : ''}`);
      const actBtnHtml = blocked
        ? `<button type="button" class="fg-btn sm danger" data-act="unblock" data-idx="${idx}">🚫 已屏蔽·恢复</button>`
        : `<button type="button" class="fg-btn sm ${pinned ? 'sec' : 'green'}" data-act="pin" data-idx="${idx}">${pinned ? '移出手动' : '手动中转'}</button>`;
      const workPillHtml = wLabel ? `<span class="fg-char-work-pill" title="${escapeHtml(wLabel)}">${escapeHtml(wLabel)}</span>` : '';
      return `<div class="fg-item-wrap"><div class="fg-item fg-char-card"><div class="fg-char-head"><strong class="fg-char-name" title="${escapeHtml(cleanDisplayCharName(nameStr))}">${escapeHtml(cleanDisplayCharName(nameStr))}</strong>${skinBadgeHtml}${workPillHtml}</div><div class="fg-kw-line">触发词：${escapeHtml(keysPreview || '无')} · ${escapeHtml(secPreview)}</div><div class="fg-char-foot"><button type="button" class="fg-btn sm sec fg-char-detail-btn" data-act="detail" data-idx="${idx}">触发词</button><button type="button" class="fg-btn sm sec" data-act="edit" data-idx="${idx}" title="DIY修改此角色译名/触发词/画图设定">✏️ DIY</button>${actBtnHtml}</div></div><div class="fg-kw-drawer" style="display:none;"></div></div>`;
    };

    const htmlParts = new Array(endIdx - startIdx);
    for (let k = startIdx; k < endIdx; k++) {
      if (useFold) {
        const grp = displayGroups[k];
        if (grp.indices.length === 1) {
          htmlParts[k - startIdx] = buildSingleCharCardHtml(grp.indices[0]);
        } else {
          const isExp = expandedPersonaKeys.has(grp.key);
          const badge = `<button type="button" class="fg-skin-badge" data-persona-key="${escapeHtml(grp.key)}" title="点击展开或收起全部 ${grp.indices.length} 个皮肤/形态">${grp.indices.length}形态 ${isExp ? '▴' : '▾'}</button>`;
          let block = buildSingleCharCardHtml(grp.indices[0], badge);
          if (isExp) {
            const subCards = [];
            for (let si = 1; si < grp.indices.length; si++) {
              subCards.push(buildSingleCharCardHtml(grp.indices[si]));
            }
            block += `<div class="fg-skin-children">${subCards.join('')}</div>`;
          }
          htmlParts[k - startIdx] = block;
        }
      } else {
        htmlParts[k - startIdx] = buildSingleCharCardHtml(allFound[k]);
      }
    }
    const __prevScrollTop = preserveScroll ? box.scrollTop : 0;
    box.innerHTML = htmlParts.join('');
    box.scrollTop = __prevScrollTop;
    perfStats.lastCharRenderMs = Number((performance.now() - __rcT0).toFixed(2));
    if (perfStats.fpsActive) {
      const hud = modal.querySelector('#fg_perf_hud');
      if (hud) hud.textContent = `⚡ ${perfStats.fpsNow || '-'}fps · 作品${perfStats.lastWorkPageMs || perfStats.lastWorkRenderMs}ms · 角色${perfStats.lastCharRenderMs}ms · 扫描${perfStats.lastScanMs}ms`;
    }
  }

  function cleanDisplayCharName(name) {
    return String(name || '').replace(/\s*\([a-z0-9_:\-/!&.]+(?:\s*\([^)]*\))?\)\s*$/i, '').trim() || String(name || '');
  }

  function escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function toggleModal() {
    const bd = topDoc.getElementById(BACKDROP_ID);
    if (!bd) return;
    if (bd.classList.contains('open')) closeModal();
    else {
      syncViewportBox();
      updatePanelUI(true);
      if (activeTab === 'works') { renderWorkChips(); renderCharList(); }
      bd.classList.add('open');
      setTimeout(syncViewportBox, 60);
    }
  }

  function closeModal() {
    const bd = topDoc.getElementById(BACKDROP_ID);
    if (bd) bd.classList.remove('open');
    // 面板关闭后主动回收长列表 DOM 节点，防止应用久开后内存与排版节点累积
    const modal = topDoc.getElementById(MODAL_ID);
    if (modal) {
      const cList = modal.querySelector('#fg_char_list');
      if (cList) cList.innerHTML = '';
      const wChips = modal.querySelector('#fg_work_chips');
      if (wChips) wChips.innerHTML = '';
    }
  }

  function updatePanelUI(forceFull = false) {
    const floatBtn = topDoc.getElementById(FLOAT_ID);
    if (floatBtn) {
      const cnt = lastMatched.length;
      const idleCls = (records.length === 0 || cnt === 0) ? ' idle' : '';
      const darkCls = cfg.theme === 'dark' ? ' dark' : '';
      floatBtn.className = `mode-${cfg.floatMode}${idleCls}${darkCls}`;
      floatBtn.style.top = `${cfg.floatTopPct}%`;
      if (cfg.floatMode === 'pill') {
        floatBtn.textContent = records.length === 0 ? '⚪ 导入图鉴' : (cnt > 0 ? `🟢 图鉴 ${cnt}` : '⚪ 图鉴 0');
      } else if (cfg.floatMode === 'edge') {
        floatBtn.textContent = cnt > 0 ? String(cnt) : '‹';
      } else {
        floatBtn.textContent = '';
      }
    }

    const modal = topDoc.getElementById(MODAL_ID);
    if (!modal) return;
    const bdCheck = topDoc.getElementById(BACKDROP_ID);
    const modalOpen = Boolean(forceFull || !bdCheck || bdCheck.classList.contains('open'));
    if (!modalOpen && modal.getAttribute('data-fg-inited') === '1') return;
    modal.setAttribute('data-fg-inited', '1');
    modal.classList.toggle('dark', cfg.theme === 'dark');

    const rbBtn = modal.querySelector('#fg_rollback_btn');
    if (rbBtn) rbBtn.style.display = hasBackup ? 'inline-block' : 'none';
    const packStat = modal.querySelector('#fg_pack_stat');
    if (packStat) {
      packStat.textContent = records.length > 0
        ? `已就绪：${records.length.toLocaleString()} 人 · ${workCatalog.length.toLocaleString()} 部作品`
        : '尚未导入全库数据包';
    }

    const scopeBar = modal.querySelector('#fg_scope_bar');
    if (scopeBar) {
      if (cfg.scopeWorks.length > 0) {
        const names = cfg.scopeWorks.map((w) => (workByTag.get(w) || {}).cnLabel || w).join('、');
        scopeBar.textContent = `🎯 当前已限定仅扫描作品：${names}`;
      } else {
        scopeBar.textContent = `全库扫描（${records.length.toLocaleString()} 人 / ${workCatalog.length.toLocaleString()} 部作品${outfits.length > 0 ? ` · 服装区 ${outfits.length} 件 / 已穿 ${lastMatchedOutfits.length} 件` : ''}）`;
      }
    }

    const diagMeta = modal.querySelector('#fg_diag_meta');
    if (diagMeta) {
      const diagFloorLabel = formatFloorLabel(lastDiag.floorIds);
      diagMeta.textContent = lastDiag.time
        ? `${lastDiag.trigger} · ${lastDiag.time} · ${lastDiag.costMs}ms · ${diagFloorLabel}（共${lastDiag.msgCount}条，${lastDiag.rawLen}→${lastDiag.cleanLen}字）${lastDiag.skippedGreeting && lastDiag.msgCount === 0 ? ' [已跳过开场白]' : ''}${lastDiag.skippedNoChange ? ' [无变化]' : ''}`
        : '尚未扫描';
    }
    const diagWb = modal.querySelector('#fg_diag_wb');
    if (diagWb) diagWb.textContent = `世界书：${lastDiag.worldbookStatus}`;
    const diagChatu8 = modal.querySelector('#fg_diag_chatu8');
    if (diagChatu8) diagChatu8.textContent = `智绘姬：${lastDiag.chatu8Status}`;
    const diagPrev = modal.querySelector('#fg_diag_preview');
    if (diagPrev) {
      diagPrev.textContent = lastDiag.preview
        ? `【完整扫描文本（共 ${lastDiag.cleanLen} 字，可滑动查看）】\n${lastDiag.preview}`
        : '等待扫描（收到 AI 回复或点右上角「立即扫描」后这里会显示完整清洗正文）';
    }

    const setVal = (sel, val) => { const el = modal.querySelector(sel); if (el) el.value = String(val); };
    const setChk = (sel, val) => { const el = modal.querySelector(sel); if (el) el.checked = Boolean(val); };
    setVal('#fg_cloud_url', cfg.manifestUrl || '');
    setVal('#fg_float_mode', cfg.floatMode);
    setVal('#fg_skin_sel', getSkinObj(cfg.skin).id);
    setVal('#fg_theme_sel', cfg.theme);
    setVal('#fg_font_scale', cfg.fontScale || 'auto');
    const effScale = (cfg.fontScale === 'auto' || !cfg.fontScale) ? 1 : Number(cfg.fontScale);
    modal.style.setProperty('--fg-fs', String(effScale));
    const skinNow = getSkinObj(cfg.skin).id;
    modal.setAttribute('data-skin', skinNow);
    const floatElNow = topDoc.getElementById(FLOAT_ID);
    if (floatElNow) floatElNow.classList.toggle('skin-subtle', skinNow !== 'prichan-live');
    const pwrBtnNow = modal.querySelector('#fg_power_quick');
    if (pwrBtnNow) {
      pwrBtnNow.textContent = cfg.enabled ? '● 运行中' : '○ 已暂停';
      pwrBtnNow.classList.toggle('paused', !cfg.enabled);
    }
    const bTitleEl = modal.querySelector('#fg_brand_title');
    if (bTitleEl) bTitleEl.textContent = '同人图鉴';
    const bSubEl = modal.querySelector('#fg_brand_sub');
    if (bSubEl) bSubEl.textContent = `ON AIR · ATLAS ${SCRIPT_VERSION}`;
    const kTot = modal.querySelector('#fg_kpi_total');
    if (kTot) kTot.textContent = records.length.toLocaleString();
    const kAct = modal.querySelector('#fg_kpi_active');
    if (kAct) kAct.textContent = String(lastMatched.length);
    const kOut = modal.querySelector('#fg_kpi_outfits');
    if (kOut) kOut.textContent = `${lastMatchedOutfits.length} / ${outfits.length}`;
    setVal('#fg_role', cfg.scanRole);
    setVal('#fg_depth', cfg.scanDepth);
    setVal('#fg_max', cfg.maxEntries);
    setChk('#fg_enabled', cfg.enabled);
    setChk('#fg_auto_select', cfg.autoSelectBook);
    setChk('#fg_clean_text', cfg.cleanText);
    setChk('#fg_skin_filter', cfg.smartSkinFilter);
    setChk('#fg_skip_greeting', cfg.skipGreeting !== false);
    setChk('#fg_toast_toggle', cfg.showToast);

    const activeTitle = modal.querySelector('#fg_active_title');
    if (activeTitle) activeTitle.textContent = `当前绿灯中转角色（${lastMatched.length} 人${lastMatchedOutfits.length > 0 ? ` + 服装 ${lastMatchedOutfits.length} 件` : ''}）`;
    if (activeTab === 'outfits') renderOutfitTab();

    // 清理过期多选状态，防止后台同步后残留无效 ID
    const validActiveCids = new Set(lastMatched.map((m) => m.cid || recordIds[m.idx]).filter(Boolean));
    for (const c of Array.from(activeSelIds)) { if (!validActiveCids.has(c)) activeSelIds.delete(c); }
    if (lastMatched.length === 0) { activeBatchMode = false; activeSelIds.clear(); }

    const validBlockedCids = new Set(cfg.blockedIds || []);
    for (const c of Array.from(blockedSelIds)) { if (!validBlockedCids.has(c)) blockedSelIds.delete(c); }
    if (cfg.blockedIds.length === 0) { blockedBatchMode = false; blockedSelIds.clear(); }

    // 撤销按钮与绿灯区批量工具栏
    const undoBtn = modal.querySelector('#fg_batch_undo_btn');
    if (undoBtn) {
      undoBtn.style.display = lastBatchUndo ? 'inline-block' : 'none';
      if (lastBatchUndo) undoBtn.title = `撤销：${lastBatchUndo.desc}`;
    }
    const activeBatchBtn = modal.querySelector('#fg_active_batch_btn');
    const activeBatchBar = modal.querySelector('#fg_active_batch_bar');
    if (activeBatchBtn) {
      activeBatchBtn.style.display = (lastMatched.length >= 2 || activeBatchMode) ? 'inline-block' : 'none';
      activeBatchBtn.textContent = activeBatchMode ? '退出批量' : '批量管理';
      activeBatchBtn.className = activeBatchMode ? 'fg-btn sm green' : 'fg-btn sm sec';
    }
    if (activeBatchBar) {
      activeBatchBar.style.display = activeBatchMode ? 'flex' : 'none';
      if (activeBatchMode) {
        const selCount = activeSelIds.size;
        const dropCount = Math.max(0, lastMatched.length - selCount);
        const selAllBtn = modal.querySelector('#fg_active_sel_all');
        const blkSelBtn = modal.querySelector('#fg_active_blk_sel');
        const keepSelBtn = modal.querySelector('#fg_active_keep_sel');
        if (selAllBtn) selAllBtn.textContent = (selCount > 0 && selCount === lastMatched.length) ? '取消全选' : `全选 (${lastMatched.length})`;
        if (blkSelBtn) {
          blkSelBtn.disabled = selCount === 0;
          blkSelBtn.textContent = `屏蔽所选 (${selCount})`;
        }
        if (keepSelBtn) {
          keepSelBtn.disabled = selCount === 0 || dropCount === 0;
          keepSelBtn.textContent = dropCount > 0 && selCount > 0 ? `只留所选 (${selCount}，屏蔽其余${dropCount})` : `只留所选 (${selCount})`;
        }
      }
    }

    const chips = modal.querySelector('#fg_active_chips');
    const activeDetail = modal.querySelector('#fg_active_detail');
    if (chips) {
      chips.innerHTML = '';
      if (activeDetail && (lastMatched.length === 0 || activeBatchMode)) {
        activeDetail.style.display = 'none';
        activeDetail.innerHTML = '';
        activeDetail.removeAttribute('data-idx');
      }
      if (lastMatched.length === 0) {
        chips.innerHTML = '<span class="fg-muted">当前未命中角色（中转书保持零误触空状态）</span>';
      } else {
        for (const item of lastMatched) {
          const targetCid = item.cid || recordIds[item.idx];
          const chip = topDoc.createElement('span');
          const isSel = activeBatchMode && targetCid && activeSelIds.has(targetCid);
          chip.className = (item.pinned ? 'fg-chip pin' : 'fg-chip') + (activeBatchMode ? ' selectable' : '') + (isSel ? ' sel' : '');
          chip.style.cursor = 'pointer';
          if (activeBatchMode) {
            chip.title = '点击勾选 / 取消勾选';
            chip.textContent = `${isSel ? '☑ ' : '☐ '}${item.pinned ? '★ ' : ''}${cleanDisplayCharName(item.name)} (${item.matchedKeys[0] || ''})`;
            chip.addEventListener('click', () => {
              if (!targetCid) return;
              if (activeSelIds.has(targetCid)) activeSelIds.delete(targetCid);
              else activeSelIds.add(targetCid);
              updatePanelUI();
            });
          } else {
            chip.title = `点击查看完整触发条件与写入内容（本次命中：${item.matchedKeys.join(', ')}）`;
            chip.textContent = `${item.pinned ? '★ ' : '✦ '}${cleanDisplayCharName(item.name)} (${item.matchedKeys[0] || ''})`;
            chip.addEventListener('click', () => {
              if (!activeDetail) return;
              const curKey = activeDetail.getAttribute('data-idx');
              if (activeDetail.style.display !== 'none' && curKey === String(item.idx)) {
                activeDetail.style.display = 'none';
                activeDetail.removeAttribute('data-idx');
                return;
              }
              const tInfo = describeCharTriggerInfo(item.idx);
              if (!tInfo) return;
              activeDetail.setAttribute('data-idx', String(item.idx));
              activeDetail.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;"><strong>${escapeHtml(cleanDisplayCharName(tInfo.name))} · 触发条件详情</strong><button type="button" class="fg-btn sm sec" id="fg_close_active_detail">收起</button></div>${buildTriggerDetailHTML(tInfo, item.matchedKeys)}`;
              activeDetail.style.display = 'block';
              const clsBtn = activeDetail.querySelector('#fg_close_active_detail');
              if (clsBtn) clsBtn.addEventListener('click', () => { activeDetail.style.display = 'none'; activeDetail.removeAttribute('data-idx'); });
            });
            const rm = topDoc.createElement('button');
            rm.type = 'button';
            rm.textContent = '×';
            rm.title = item.pinned ? '移出手动中转' : '关掉此误触发（省 Token）';
            rm.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (item.pinned) {
                snapshotBatchUndo(`移出手动 ${item.name}`);
                cfg.pinnedIds = cfg.pinnedIds.filter((x) => x !== targetCid);
                saveCfg();
                runSync(true, '移出手动');
              } else if (targetCid) {
                snapshotBatchUndo(`屏蔽 ${item.name}`);
                if (!cfg.blockedIds.includes(targetCid)) cfg.blockedIds.push(targetCid);
                saveCfg();
                runSync(true, `手动关掉 ${item.name}`);
              }
            });
            chip.appendChild(rm);
          }
          chips.appendChild(chip);
        }
      }
    }

    // 渲染独立「屏蔽名单」卡片（支持精准批量恢复 + 本楼命中自动置顶 + 筛选全选）
    const blkTitle = modal.querySelector('#fg_blocked_title');
    const blkSearchRow = modal.querySelector('#fg_blocked_search_row');
    const blkSearchInput = modal.querySelector('#fg_blocked_search');
    const blkChips = modal.querySelector('#fg_blocked_chips');
    const clearBlkBtn = modal.querySelector('#fg_clear_blocks');
    const clearBlkCard = modal.querySelector('#fg_clear_blocks_card');
    const blkBatchBtn = modal.querySelector('#fg_blk_batch_btn');
    const blkBatchBar = modal.querySelector('#fg_blk_batch_bar');
    const blkFloorBtn = modal.querySelector('#fg_blk_floor_btn');
    const blkSelFloorBtn = modal.querySelector('#fg_blk_sel_floor');
    const blkSelVisBtn = modal.querySelector('#fg_blk_sel_vis');
    const blkRestoreSelBtn = modal.querySelector('#fg_blk_restore_sel');

    const hasBlocks = cfg.blockedIds.length > 0;
    const floorHitMap = new Map();
    for (const fh of lastBlockedFloorHits) {
      if (validBlockedCids.has(fh.cid)) floorHitMap.set(fh.cid, fh);
    }
    const floorHitCount = floorHitMap.size;

    if (blkTitle) {
      blkTitle.textContent = `🚫 屏蔽名单（${cfg.blockedIds.length} 人${floorHitCount > 0 ? ` · 本楼命中 ${floorHitCount} 人` : ''}）`;
    }
    if (clearBlkBtn) clearBlkBtn.style.display = hasBlocks ? 'inline-block' : 'none';
    if (clearBlkCard) clearBlkCard.style.display = hasBlocks ? 'inline-block' : 'none';
    if (blkBatchBtn) {
      blkBatchBtn.style.display = (cfg.blockedIds.length >= 2 || blockedBatchMode) ? 'inline-block' : 'none';
      blkBatchBtn.textContent = blockedBatchMode ? '退出批量' : '批量恢复';
      blkBatchBtn.className = blockedBatchMode ? 'fg-btn sm green' : 'fg-btn sm sec';
    }
    if (blkFloorBtn) {
      blkFloorBtn.style.display = floorHitCount > 0 ? 'inline-block' : 'none';
      blkFloorBtn.textContent = blockedBatchMode ? `选中本楼命中 (${floorHitCount})` : `恢复本楼命中 (${floorHitCount})`;
    }
    if (blkSearchRow) blkSearchRow.style.display = (cfg.blockedIds.length >= 2 || blockedBatchMode) ? 'flex' : 'none';

    const visibleBlockedIds = [];
    if (blkChips) {
      if (!hasBlocks) {
        blkChips.innerHTML = '<span class="fg-muted">暂无屏蔽角色（在上方命中胶囊点 × 或使用「批量管理」可屏蔽误触发，随时可在这里精准恢复）</span>';
      } else {
        const bq = (blkSearchInput && blkSearchInput.value ? blkSearchInput.value : '').trim().toLowerCase();
        blkChips.innerHTML = '';
        // 本楼命中的已屏蔽角色自动排在最前面
        const orderedBlocked = [...cfg.blockedIds].sort((a, b) => {
          const ha = floorHitMap.has(a) ? 0 : 1;
          const hb = floorHitMap.has(b) ? 0 : 1;
          return ha - hb;
        });
        let shown = 0;
        for (const bid of orderedBlocked) {
          const bIdx = idToIdx.get(bid);
          const bName = (bIdx !== undefined && records[bIdx]) ? cleanDisplayCharName(records[bIdx][0]) : bid.split('::').pop();
          const bWork = (bIdx !== undefined && recordWorkTag[bIdx] && workByTag.get(recordWorkTag[bIdx]))
            ? workByTag.get(recordWorkTag[bIdx]).cnLabel
            : '';
          if (bq && !bName.toLowerCase().includes(bq) && !bWork.toLowerCase().includes(bq) && !bid.toLowerCase().includes(bq)) {
            continue;
          }
          shown++;
          visibleBlockedIds.push(bid);
          const isFloorHit = floorHitMap.has(bid);
          const isSel = blockedBatchMode && blockedSelIds.has(bid);
          const bChip = topDoc.createElement('span');
          bChip.className = 'fg-chip blk' + (isFloorHit ? ' floor-hit' : '') + (blockedBatchMode ? ' selectable' : '') + (isSel ? ' sel' : '');
          bChip.style.cursor = 'pointer';
          if (blockedBatchMode) {
            bChip.title = `点击勾选 / 取消勾选「${bName}」`;
            bChip.innerHTML = `${isSel ? '☑ ' : '☐ '}${escapeHtml(bName)}${bWork ? ` · ${escapeHtml(bWork)}` : ''}${isFloorHit ? '<span class="fg-floor-tag">本楼</span>' : ''}`;
            bChip.addEventListener('click', () => {
              if (blockedSelIds.has(bid)) blockedSelIds.delete(bid);
              else blockedSelIds.add(bid);
              updatePanelUI();
            });
          } else {
            bChip.title = `点击恢复「${bName}」的自动触发`;
            bChip.innerHTML = `${escapeHtml(bName)}${bWork ? ` · ${escapeHtml(bWork)}` : ''}${isFloorHit ? '<span class="fg-floor-tag">本楼</span>' : ''} ↺`;
            bChip.addEventListener('click', () => {
              snapshotBatchUndo(`恢复 ${bName}`);
              cfg.blockedIds = cfg.blockedIds.filter((x) => x !== bid);
              saveCfg();
              runSync(true, `恢复 ${bName}`);
            });
          }
          blkChips.appendChild(bChip);
        }
        if (shown === 0) blkChips.innerHTML = '<span class="fg-muted">屏蔽名单里没有匹配该关键词的角色</span>';
      }
    }

    if (blkBatchBar) {
      blkBatchBar.style.display = blockedBatchMode ? 'flex' : 'none';
      if (blockedBatchMode) {
        const visAllSel = visibleBlockedIds.length > 0 && visibleBlockedIds.every((c) => blockedSelIds.has(c));
        if (blkSelVisBtn) {
          blkSelVisBtn.setAttribute('data-vis-ids', visibleBlockedIds.join('\n'));
          blkSelVisBtn.disabled = visibleBlockedIds.length === 0;
          blkSelVisBtn.textContent = visAllSel ? `取消当前筛选 (${visibleBlockedIds.length})` : `全选当前筛选 (${visibleBlockedIds.length})`;
        }
        if (blkSelFloorBtn) {
          blkSelFloorBtn.style.display = floorHitCount > 0 ? 'inline-block' : 'none';
          const floorAllSel = floorHitCount > 0 && Array.from(floorHitMap.keys()).every((c) => blockedSelIds.has(c));
          blkSelFloorBtn.textContent = floorAllSel ? `取消本楼命中 (${floorHitCount})` : `选中本楼命中 (${floorHitCount})`;
        }
        if (blkRestoreSelBtn) {
          const selN = blockedSelIds.size;
          blkRestoreSelBtn.disabled = selN === 0;
          blkRestoreSelBtn.textContent = `恢复所选 (${selN})`;
        }
      }
    }
  }

  function cleanupUI() {
    isDestroyed = true;
    if (legacyMigrateTimer) { clearTimeout(legacyMigrateTimer); legacyMigrateTimer = null; }
    terminateScanWorker();
    if (perfStats.fpsRafId) { cancelAnimationFrame(perfStats.fpsRafId); perfStats.fpsRafId = 0; perfStats.fpsActive = false; }
    if (debounceTimer) clearTimeout(debounceTimer);
    if (toastTimer) clearTimeout(toastTimer);
    if (workSearchTimer) clearTimeout(workSearchTimer);
    if (charSearchTimer) clearTimeout(charSearchTimer);
    if (blkSearchTimer) clearTimeout(blkSearchTimer);
    if (outfitSearchTimer) clearTimeout(outfitSearchTimer);
    for (const st of eventStops) {
      try { if (st && typeof st.stop === 'function') st.stop(); } catch {}
    }
    eventStops = [];
    try {
      const cur = topWin[CTRL_KEY];
      if (!cur || cur.instanceId === INSTANCE_ID) purgeStaleDOM();
    } catch { purgeStaleDOM(); }
    try {
      if (topWin[CTRL_KEY] && topWin[CTRL_KEY].instanceId === INSTANCE_ID) {
        delete topWin[CTRL_KEY];
      }
    } catch {}
  }

  function bindEvents() {
    if (typeof eventOn !== 'function') return;
    const listen = (ev, fn) => {
      if (!ev) return;
      try {
        const res = eventOn(ev, fn);
        if (res && typeof res.stop === 'function') eventStops.push(res);
      } catch {}
    };
    if (typeof tavern_events !== 'undefined') {
      listen(tavern_events.MESSAGE_RECEIVED, () => scheduleSync(200, '收到AI回复'));
      listen(tavern_events.MESSAGE_SENT, () => {
        if (cfg.scanRole === 'all') scheduleSync(200, '发送消息');
      });
      listen(tavern_events.MESSAGE_EDITED, () => scheduleSync(250, '编辑消息'));
      listen(tavern_events.MESSAGE_SWIPED, () => scheduleSync(250, '切换回复'));
      listen(tavern_events.MESSAGE_DELETED, () => scheduleSync(250, '删除消息'));
      listen(tavern_events.CHAT_CHANGED, () => {
        chatSessionEpoch++;
        lastSyncSig = '';
        activeBatchMode = false;
        blockedBatchMode = false;
        activeSelIds.clear();
        blockedSelIds.clear();
        scheduleSync(400, '切换聊天');
      });
    }
    if (typeof getButtonEvent === 'function') {
      listen(getButtonEvent(BUTTON_NAME), toggleModal);
    }
  }

  async function init() {
    try {
      const prev = topWin[CTRL_KEY];
      if (prev && prev.instanceId !== INSTANCE_ID && typeof prev.destroy === 'function') {
        prev.destroy();
      }
      topWin[CTRL_KEY] = { version: SCRIPT_VERSION, instanceId: INSTANCE_ID, destroy: cleanupUI };
    } catch {}
    mountUI();
    bindEvents();
    try {
      const __idbT0 = performance.now();
      const [saved, bakExists] = await Promise.all([loadPackFromDB(), hasBackupInDB().catch(() => false)]);
      perfStats.idbLoadMs = Number((performance.now() - __idbT0).toFixed(1));
      if (isDestroyed) return;
      hasBackup = Boolean(bakExists);
      const hasDiyCustomOnBoot = Array.isArray(cfg.diyCustomChars) && cfg.diyCustomChars.length > 0;
      if (saved && Array.isArray(saved.records) && saved.records.length > 0) {
        buildIndex(saved);
        updatePanelUI();
        scheduleSync(800, '启动自动扫描');
      } else if (hasDiyCustomOnBoot) {
        buildIndex({ version: 'diy-only', count: 0, volumes: [], records: [], workMeta: {}, outfits: [] });
        updatePanelUI();
        scheduleSync(800, '启动自动扫描');
      }
    } catch (err) {
      lastDiag.worldbookStatus = `IndexedDB 提示：${err && err.message ? err.message : String(err)}`;
      updatePanelUI();
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      RELAY_BOOK_NAME,
      cleanTavernText,
      cleanDisplayCharName,
      buildCloudCandidateUrls,
      applySelectionContainer,
      resolveRelativeUrl,
      buildIndex,
      normalizeImportedRecords,
      computeCanonicalId,
      healthAuditRecords,
      deduplicateCurrentRecords,
      mergePackRecords,
      getPinnedIds: () => cfg.pinnedIds,
      setPinnedIds: (ids) => { cfg.pinnedIds = ids; },
      getBlockedIds: () => cfg.blockedIds,
      setBlockedIds: (ids) => { cfg.blockedIds = ids; },
      getIdToIdx: () => idToIdx,
      scanTextForMatches,
      getRecentChatPayload,
      formatFloorLabel,
      describeCharTriggerInfo,
      scanBlockedHitsInText,
      setSkipGreeting: (v) => { cfg.skipGreeting = Boolean(v); },
      getWorkCatalog: () => workCatalog,
      getFilteredSortedWorks,
      setCatFilter: (c, s = 'all', sort = 'year_desc') => { selectedCat = c; selectedSub = s; workSortMode = sort; },
      setScopeWorks: (arr) => { cfg.scopeWorks = arr; },
      init,
      toggleModal,
      cleanupUI,
      matchSingleKey,
      findChatu8Config,
      mergePackRecords,
      normalizeImportedRecords,
      importMergePack,
      downloadCloudPack,
      getOutfitsCount: () => outfits.length,
      getRecords: () => records,
      extractCharTraits,
      inferWorkRegion,
      getWorkEra,
      setRegionEraFilter: (reg = 'all', era = 'all') => { selectedRegion = reg; selectedEra = era; },
    };
    return;
  }

  if (typeof $ === 'function') {
    $(() => { init(); });
    $(window).on('pagehide', cleanupUI);
  } else {
    setTimeout(init, 300);
    window.addEventListener('pagehide', cleanupUI);
  }
})();
