// z站搜索页筛选项（2026-12 采集自站点搜索页下拉）。前后端共用一份，保证校验与提交值一致。
export const SEARCH_FORMATS = [
  {
    "value": "KINDLE-READY",
    "label": "可用于 Kindle"
  },
  {
    "value": "AZW",
    "label": "AZW"
  },
  {
    "value": "AZW3",
    "label": "AZW3"
  },
  {
    "value": "CBZ",
    "label": "CBZ"
  },
  {
    "value": "DJV",
    "label": "DJV"
  },
  {
    "value": "DJVU",
    "label": "DJVU"
  },
  {
    "value": "EPUB",
    "label": "EPUB"
  },
  {
    "value": "FB2",
    "label": "FB2"
  },
  {
    "value": "LIT",
    "label": "LIT"
  },
  {
    "value": "MOBI",
    "label": "MOBI"
  },
  {
    "value": "PDF",
    "label": "PDF"
  },
  {
    "value": "RTF",
    "label": "RTF"
  },
  {
    "value": "TXT",
    "label": "TXT"
  }
];

export const SEARCH_TYPES = [
  {
    "value": "book",
    "label": "书籍"
  },
  {
    "value": "article",
    "label": "文章"
  }
];

export const SEARCH_LANGUAGES = [
  {
    "value": "chinese",
    "label": "中文"
  },
  {
    "value": "ukrainian",
    "label": "乌克兰语"
  },
  {
    "value": "urdu",
    "label": "乌拉都语"
  },
  {
    "value": "armenian",
    "label": "亚美尼亚语"
  },
  {
    "value": "russian",
    "label": "俄语"
  },
  {
    "value": "hindi",
    "label": "印地语"
  },
  {
    "value": "indonesian",
    "label": "印度尼西亚语"
  },
  {
    "value": "turkish",
    "label": "土耳其语"
  },
  {
    "value": "serbian",
    "label": "塞尔维亚语"
  },
  {
    "value": "bengali",
    "label": "孟加拉语"
  },
  {
    "value": "greek",
    "label": "希腊语"
  },
  {
    "value": "german",
    "label": "德语"
  },
  {
    "value": "italian",
    "label": "意大利语"
  },
  {
    "value": "japanese",
    "label": "日语"
  },
  {
    "value": "pashto",
    "label": "普什图语"
  },
  {
    "value": "georgian",
    "label": "格鲁吉亚语"
  },
  {
    "value": "french",
    "label": "法语"
  },
  {
    "value": "polish",
    "label": "波兰语"
  },
  {
    "value": "telugu",
    "label": "泰卢固语"
  },
  {
    "value": "thai",
    "label": "泰语"
  },
  {
    "value": "traditional chinese",
    "label": "繁体字"
  },
  {
    "value": "english",
    "label": "英语"
  },
  {
    "value": "dutch",
    "label": "荷兰语"
  },
  {
    "value": "portuguese",
    "label": "葡萄牙语"
  },
  {
    "value": "spanish",
    "label": "西班牙语"
  },
  {
    "value": "vietnamese",
    "label": "越南语"
  },
  {
    "value": "azerbaijani",
    "label": "阿塞拜疆语"
  },
  {
    "value": "arabic",
    "label": "阿拉伯语"
  },
  {
    "value": "korean",
    "label": "韩语"
  },
  {
    "value": "malaysian",
    "label": "马来西亚语"
  },
  {
    "value": "erzya",
    "label": "Erzya"
  },
  {
    "value": "karakalpak",
    "label": "Karakalpak"
  },
  {
    "value": "moksha",
    "label": "Moksha"
  },
  {
    "value": "esperanto",
    "label": "世界语"
  },
  {
    "value": "danish",
    "label": "丹麦语"
  },
  {
    "value": "uzbek",
    "label": "乌兹别克语"
  },
  {
    "value": "norwegian_bokmal",
    "label": "书面挪威语"
  },
  {
    "value": "tagalog",
    "label": "他加禄语 (Filipino)"
  },
  {
    "value": "inuktitut",
    "label": "伊努伊特语"
  },
  {
    "value": "ido",
    "label": "伊多语"
  },
  {
    "value": "igbo",
    "label": "伊格博语"
  },
  {
    "value": "bulgarian",
    "label": "保加利亚语"
  },
  {
    "value": "sindhi",
    "label": "信德语"
  },
  {
    "value": "sinhala",
    "label": "僧伽罗语"
  },
  {
    "value": "kashmiri",
    "label": "克什米尔语"
  },
  {
    "value": "croatian",
    "label": "克罗地亚语"
  },
  {
    "value": "crimean",
    "label": "克里米亚鞑靼语"
  },
  {
    "value": "cree",
    "label": "克里语"
  },
  {
    "value": "icelandic",
    "label": "冰岛语"
  },
  {
    "value": "breton",
    "label": "凯尔特语"
  },
  {
    "value": "kongo",
    "label": "刚果语"
  },
  {
    "value": "galician",
    "label": "加利西亚语"
  },
  {
    "value": "catalan",
    "label": "加泰罗尼亚语"
  },
  {
    "value": "hungarian",
    "label": "匈牙利语"
  },
  {
    "value": "north_ndebele",
    "label": "北恩德贝勒语"
  },
  {
    "value": "northern_sami",
    "label": "北萨米语"
  },
  {
    "value": "south_ndebele",
    "label": "南恩德贝勒语"
  },
  {
    "value": "afrikaans",
    "label": "南非语"
  },
  {
    "value": "kanuri",
    "label": "卡努里语"
  },
  {
    "value": "kannada",
    "label": "卡纳达语"
  },
  {
    "value": "luba-katanga",
    "label": "卢巴-加丹加语"
  },
  {
    "value": "luxembourgish",
    "label": "卢森堡语"
  },
  {
    "value": "gujarati",
    "label": "古吉拉特语"
  },
  {
    "value": "kyrgyz",
    "label": "吉尔吉斯语"
  },
  {
    "value": "kazakh",
    "label": "哈萨克语"
  },
  {
    "value": "inupiaq",
    "label": "因努伊特语"
  },
  {
    "value": "interlingua",
    "label": "国际语"
  },
  {
    "value": "turkmen",
    "label": "土库曼语"
  },
  {
    "value": "indigenous",
    "label": "土著语"
  },
  {
    "value": "ewe",
    "label": "埃维语"
  },
  {
    "value": "kinyarwanda",
    "label": "基尼亚卢旺达语"
  },
  {
    "value": "kikuyu",
    "label": "基库尤语"
  },
  {
    "value": "tajik",
    "label": "塔吉克语"
  },
  {
    "value": "southern_sotho",
    "label": "塞索托语"
  },
  {
    "value": "quechua",
    "label": "奇楚亚语"
  },
  {
    "value": "occitan",
    "label": "奥克西唐语"
  },
  {
    "value": "ojibwa",
    "label": "奥吉布韦语"
  },
  {
    "value": "oromo",
    "label": "奥罗莫语"
  },
  {
    "value": "ossetian",
    "label": "奥赛梯语"
  },
  {
    "value": "odia",
    "label": "奥迪亚语"
  },
  {
    "value": "dzongkha",
    "label": "宗卡语"
  },
  {
    "value": "fulah",
    "label": "富拉尼语"
  },
  {
    "value": "nepali",
    "label": "尼泊尔语"
  },
  {
    "value": "norwegian_nynorsk",
    "label": "尼诺斯克语"
  },
  {
    "value": "bashkir",
    "label": "巴什基尔语"
  },
  {
    "value": "pali",
    "label": "巴利语"
  },
  {
    "value": "basque",
    "label": "巴斯克语"
  },
  {
    "value": "brazilian",
    "label": "巴西葡萄牙语"
  },
  {
    "value": "hebrew",
    "label": "希伯来语"
  },
  {
    "value": "hiri_motu",
    "label": "希里摩图语"
  },
  {
    "value": "ganda",
    "label": "干达语"
  },
  {
    "value": "kurdish",
    "label": "库尔德"
  },
  {
    "value": "kuanyama",
    "label": "库纳马语"
  },
  {
    "value": "tigrinya",
    "label": "底格莱语"
  },
  {
    "value": "ndonga",
    "label": "恩东加语"
  },
  {
    "value": "yiddish",
    "label": "意地绪语"
  },
  {
    "value": "latin",
    "label": "拉丁语"
  },
  {
    "value": "latvian",
    "label": "拉脱维亚语"
  },
  {
    "value": "malayalam",
    "label": "拉雅拉姆语"
  },
  {
    "value": "norwegian",
    "label": "挪威语"
  },
  {
    "value": "czech",
    "label": "捷克语"
  },
  {
    "value": "moldavian",
    "label": "摩尔多瓦语"
  },
  {
    "value": "sardinian",
    "label": "撒丁语"
  },
  {
    "value": "church_slavic",
    "label": "教会斯拉夫语"
  },
  {
    "value": "fijian",
    "label": "斐济语"
  },
  {
    "value": "slovak",
    "label": "斯洛伐克语"
  },
  {
    "value": "slovenian",
    "label": "斯洛文尼亚语"
  },
  {
    "value": "punjabi",
    "label": "旁遮普语"
  },
  {
    "value": "lingala",
    "label": "林加拉语"
  },
  {
    "value": "limburgan",
    "label": "林堡语"
  },
  {
    "value": "berber",
    "label": "柏柏尔人"
  },
  {
    "value": "chamorro",
    "label": "查莫罗语"
  },
  {
    "value": "herero",
    "label": "格列罗语"
  },
  {
    "value": "kalaallisut",
    "label": "格陵兰语"
  },
  {
    "value": "sango",
    "label": "桑戈语"
  },
  {
    "value": "sanskrit",
    "label": "梵文"
  },
  {
    "value": "chuvash",
    "label": "楚瓦什语"
  },
  {
    "value": "bislama",
    "label": "比斯拉马语"
  },
  {
    "value": "maori",
    "label": "毛利语"
  },
  {
    "value": "faroese",
    "label": "法罗语"
  },
  {
    "value": "bosnian",
    "label": "波斯尼亚语"
  },
  {
    "value": "persian",
    "label": "波斯语"
  },
  {
    "value": "tamil",
    "label": "泰米尔语"
  },
  {
    "value": "haitian",
    "label": "海地语"
  },
  {
    "value": "javanese",
    "label": "爪哇语"
  },
  {
    "value": "irish",
    "label": "爱尔兰语"
  },
  {
    "value": "estonian",
    "label": "爱沙尼亚语"
  },
  {
    "value": "bambara",
    "label": "班巴拉语"
  },
  {
    "value": "nauru",
    "label": "瑙鲁语"
  },
  {
    "value": "swedish",
    "label": "瑞典语"
  },
  {
    "value": "guarani",
    "label": "瓜拉尼语"
  },
  {
    "value": "belarusian",
    "label": "白俄罗斯语"
  },
  {
    "value": "gaelic",
    "label": "盖耳语"
  },
  {
    "value": "cornish",
    "label": "科恩语"
  },
  {
    "value": "komi",
    "label": "科米"
  },
  {
    "value": "corsican",
    "label": "科西嘉语"
  },
  {
    "value": "lithuanian",
    "label": "立陶宛语"
  },
  {
    "value": "somali",
    "label": "索马里语"
  },
  {
    "value": "navajo",
    "label": "纳瓦霍语"
  },
  {
    "value": "shona",
    "label": "绍纳语"
  },
  {
    "value": "manx",
    "label": "缅因语"
  },
  {
    "value": "burmese",
    "label": "缅甸语"
  },
  {
    "value": "romansh",
    "label": "罗曼什语"
  },
  {
    "value": "romanian",
    "label": "罗马尼亚语"
  },
  {
    "value": "lao",
    "label": "老挝语"
  },
  {
    "value": "aymara",
    "label": "艾马拉语"
  },
  {
    "value": "finnish",
    "label": "芬兰语"
  },
  {
    "value": "sundanese",
    "label": "苏丹语"
  },
  {
    "value": "samoan",
    "label": "萨摩亚语"
  },
  {
    "value": "mongolian",
    "label": "蒙古语"
  },
  {
    "value": "occidental",
    "label": "西方国际语"
  },
  {
    "value": "tibetan",
    "label": "西藏语"
  },
  {
    "value": "sichuan_yi",
    "label": "诺苏"
  },
  {
    "value": "hausa",
    "label": "豪萨语"
  },
  {
    "value": "chechen",
    "label": "车臣语"
  },
  {
    "value": "akan",
    "label": "阿坎语"
  },
  {
    "value": "amharic",
    "label": "阿姆哈拉语"
  },
  {
    "value": "albanian",
    "label": "阿尔巴尼亚语"
  },
  {
    "value": "avaric",
    "label": "阿尔瓦语"
  },
  {
    "value": "abkhazian",
    "label": "阿布哈兹语"
  },
  {
    "value": "aragonese",
    "label": "阿拉贡语"
  },
  {
    "value": "afar",
    "label": "阿法尔语"
  },
  {
    "value": "avestan",
    "label": "阿维斯陀语"
  },
  {
    "value": "assamese",
    "label": "阿萨姆语"
  },
  {
    "value": "rundi",
    "label": "隆迪语"
  },
  {
    "value": "tatar",
    "label": "鞑靼语"
  },
  {
    "value": "macedonian",
    "label": "马其顿语"
  },
  {
    "value": "maltese",
    "label": "马尔他语"
  },
  {
    "value": "divehi",
    "label": "马尔代夫语"
  },
  {
    "value": "marathi",
    "label": "马拉提语"
  },
  {
    "value": "marshallese",
    "label": "马歇尔语"
  },
  {
    "value": "malagasy",
    "label": "马达加斯加语"
  },
  {
    "value": "central_khmer",
    "label": "高棉语"
  },
  {
    "value": "chichewa",
    "label": "齐切瓦语"
  }
];

export const SEARCH_FORMAT_VALUES = new Set(SEARCH_FORMATS.map(item => item.value));
export const SEARCH_LANGUAGE_VALUES = new Set(SEARCH_LANGUAGES.map(item => item.value));
export const SEARCH_TYPE_VALUES = new Set(SEARCH_TYPES.map(item => item.value));
