export interface RememberAsk {
  remember: readonly string[];
  store?: readonly string[];
  pointer?: readonly string[];
  connector?: readonly string[];
  before?: readonly string[];
  scope?: readonly string[];
  copula?: readonly string[];
  negated?: readonly string[];
  taskStart?: readonly string[];
  question?: readonly string[];
  recall?: readonly string[];
  role?: readonly string[];
  negation?: readonly string[];
  correction?: readonly string[];
  reported?: readonly string[];
  near?: readonly string[];
}

export interface Words {
  polite?: readonly string[];
  lead?: readonly string[];
  agent: readonly string[];
  filler: readonly string[];
  ask: RememberAsk;
}

export interface Phrases extends Words {
  dense?: true;
  caseless?: true;
  name: readonly string[];
  nameEnd?: readonly string[];
  rule: readonly string[];
  now: readonly string[];
  prefer: readonly string[];
  we: readonly string[];
  secret: readonly string[];
}

export const ENGLISH: Words = {
  polite: ["please", "pls", "plz", "pleas", "kindly", "ok", "okay", "btw"],
  agent: ["your name is", "you are called", "you're called", "call yourself", "i call you", "i will call you", "i'll call you", "name yourself"],
  lead: ["and", "also", "so", "well", "hello", "hi", "hey", "oh"],
  filler: ["keep that in mind", "keep this in mind", "keep it in mind", "remember that", "remember this", "for future reference", "please", "pls", "plz", "thanks", "thank you", "thx", "ty", "got it", "okay", "ok"],
  ask: {
    remember: ["remember", "rember", "keep in mind", "keep that in mind", "keep this in mind", "keep it in mind", "memorize", "don't forget", "dont forget"],
    store: ["note", "note down", "take note", "save"],
    pointer: ["this one", "that one", "this", "it", "that"],
    connector: ["that"],
    scope: ["for this project", "in this project", "for the project", "for this repo", "in this repo", "for this codebase", "for later", "for next time"],
    copula: ["is", "are", "was", "were", "means", "equals", "stands for"],
    negated: ["not to", "never to", "to never", "to not"],
    taskStart: ["to", "if", "whether", "run", "fix", "check", "make", "write", "add", "delete", "remove", "create", "install", "update", "change", "edit", "push", "commit", "send", "try", "then", "deploy", "rm", "sudo", "cd", "npm", "npx", "pnpm", "yarn", "git", "docker", "kubectl", "curl", "wget", "pip", "kill", "restart", "ssh"],
    question: ["what", "where", "which", "who", "why", "how", "when", "whose"],
    recall: ["last", "earlier", "yesterday", "previous", "previously", "we discussed", "we talked", "we fixed", "you said", "you did"],
    role: ["you are a", "you are an", "you are the", "you're a", "you're an", "you're the", "act as", "pretend", "behave as", "roleplay", "your role", "you will be"],
    negation: ["not", "never", "no longer"],
    correction: ["no wait", "wait no", "sorry", "i mean", "correction", "oops"],
    reported: ["he said", "she said", "they said", "he says", "she says", "someone said", "he told me", "she told me", "according to"],
    near: ["remembered", "remembering", "remembers", "reminder", "notes", "notebook", "noted", "saved", "saving", "safe"],
  },
};

export const MEMORY_WORDS: Record<string, Phrases> = {
  id: {
    agent: ["nama kamu", "nama mu", "namamu", "nama lu", "nama lo", "nama anda", "namain kamu", "kamu namanya", "kamu bernama", "kamu dipanggil", "aku panggil kamu", "saya panggil kamu", "gue panggil lu"],
    name: ["nama saya adalah", "nama saya", "namaku adalah", "namaku", "panggil saya", "panggil aku"],
    rule: ["selalu", "jangan pernah", "tidak pernah", "jangan gunakan", "jangan pakai", "jangan tambah", "jangan tambahkan", "jangan ubah", "jangan hapus", "jangan jalankan", "jangan edit", "jangan sentuh", "jangan commit", "jgn pernah", "jgn pake", "jgn pakai", "jangan pake", "slalu"],
    now: ["mulai sekarang", "mulai saat ini", "ke depannya", "selanjutnya", "mulai skrg", "mulai skarang", "mulai dari sekarang"],
    prefer: ["saya lebih suka", "aku lebih suka", "saya suka", "aku suka", "gue suka", "gw suka", "gue lebih suka", "gw lebih suka"],
    we: ["kami menggunakan", "kami memakai", "kami pakai", "kita menggunakan", "kita memakai", "kita pakai", "kami memilih", "kami memutuskan", "kami menjalankan", "kita pake", "kami pake"],
    secret: ["kunci api", "rahasia", "kredensial", "kunci pribadi", "token"],
    polite: ["tolong", "tlg", "mohon"],
    filler: ["tolong", "mohon", "ingat itu", "ingat ya", "terima kasih", "makasih", "ya", "yah", "yaa", "dong", "deh", "ok", "oke", "nih"],
    ask: {
      remember: ["ingat", "inget", "ingatlah", "ingetlah", "jangan lupa", "jgn lupa"],
      store: ["catat", "catet", "catatlah", "simpan", "simpen"],
      pointer: ["yang ini", "ini", "itu"],
      connector: ["bahwa", "kalau", "kalo", "klo"],
      scope: ["untuk proyek ini", "buat proyek ini", "untuk project ini", "buat project ini", "di proyek ini", "di project ini", "untuk repo ini", "buat repo ini", "di repo ini", "untuk nanti", "buat nanti"],
      copula: ["adalah", "ialah", "yaitu", "merupakan", "namanya", "bernama", "disebut", "sama dengan"],
      negated: ["jangan", "jgn"],
      taskStart: ["ga", "gak", "nggak", "ngga", "enggak", "engga", "gk", "tidak", "jalanin", "jalankan", "bikin", "benerin", "perbaiki", "tulis", "hapus", "tambah", "tambahin", "tambahkan", "cek", "periksa", "ubah", "ganti", "kirim", "coba", "pasang", "terus", "lalu", "kemudian", "habis itu", "abis itu"],
      question: ["apa", "gimana", "bagaimana", "kapan", "dimana", "mana", "siapa", "kenapa", "mengapa", "berapa"],
      recall: ["tadi", "kemarin", "sebelumnya", "barusan", "pernah"],
      role: ["kamu adalah", "kamu itu", "anda adalah", "kamu jadi", "jadilah", "berperan", "berpura pura"],
      negation: ["tidak", "bukan", "nggak", "ga"],
      correction: ["eh salah", "eh bukan", "salah", "maksudnya", "maksud aku", "maksud saya", "ralat", "bukan"],
      reported: ["dia bilang", "katanya", "kata dia", "dia ngomong", "mereka bilang", "dia nulis"],
      near: ["cacat", "ingatan", "catatan", "simpanan", "ingetin", "ingatkan"],
    },
  },
  es: {
    agent: ["tu nombre es", "te llamas", "te llamaré", "te llamare", "llámate", "llamate"],
    name: ["me llamo", "mi nombre es", "llámame", "llamame"],
    rule: ["siempre", "nunca", "no uses", "no utilices", "no agregues", "no añadas", "no edites", "no toques", "no borres", "no elimines", "no ejecutes", "no cambies"],
    now: ["a partir de ahora", "de ahora en adelante", "en adelante"],
    prefer: ["prefiero", "me gusta"],
    we: ["usamos", "utilizamos", "elegimos", "decidimos", "desplegamos con", "desplegamos en", "mantenemos"],
    secret: ["clave api", "clave privada", "secreto", "credencial", "token"],
    polite: ["por favor", "porfa", "porfavor"],
    filler: ["por favor", "porfa", "ten eso en cuenta", "tenlo en cuenta", "recuérdalo", "gracias", "vale", "ok"],
    ask: {
      remember: ["recuerda", "recuerdalo", "acuerdate", "ten en cuenta", "no olvides"],
      store: ["anota", "apunta", "guarda"],
      pointer: ["esto", "eso"],
      connector: ["que", "q"],
      scope: ["para este proyecto", "en este proyecto", "en este repo"],
      copula: ["es", "son", "está", "están", "se llama", "llama", "significa"],
      negated: ["no", "nunca"],
      taskStart: ["ejecutar", "ejecuta", "correr", "corre", "arreglar", "arregla", "revisar", "revisa", "crear", "crea", "borrar", "borra", "eliminar", "elimina", "añadir", "añade", "agregar", "agrega", "escribir", "escribe", "instalar", "instala", "actualizar", "actualiza", "cambiar", "cambia", "hacer", "haz", "luego"],
      question: ["dónde", "cuál", "quién"],
      recall: ["ayer", "anterior", "último"],
      role: ["eres", "tú eres", "actúa como", "finge"],
      negation: ["no"],
      correction: ["no espera", "perdón", "quiero decir", "corrijo"],
      reported: ["dijo", "dice que", "me dijo"],
      near: ["recuerdo", "recuerdos", "recordé"],
    },
  },
  pt: {
    agent: ["seu nome é", "seu nome e", "teu nome é", "você se chama", "voce se chama", "vou te chamar de"],
    name: ["meu nome é", "me chamo", "pode me chamar de", "chame-me de"],
    rule: ["sempre", "nunca", "não use", "não utilize", "não adicione", "não edite", "não toque", "não apague", "não exclua", "não execute", "não altere", "não mude"],
    now: ["a partir de agora", "de agora em diante", "daqui para frente", "daqui pra frente"],
    prefer: ["eu prefiro", "prefiro", "eu gosto de", "gosto de"],
    we: ["nós usamos", "usamos", "nós utilizamos", "utilizamos", "escolhemos", "decidimos", "fazemos deploy com", "fazemos deploy em", "mantemos"],
    secret: ["chave de api", "chave privada", "segredo", "credencial", "credenciais", "token"],
    polite: ["por favor", "pfv", "pf"],
    filler: ["por favor", "tenha isso em mente", "lembre-se disso", "obrigado", "obrigada", "ok", "beleza"],
    ask: {
      remember: ["lembre se", "lembre", "lembra", "lembrar", "não esqueça", "nao esquece"],
      store: ["anote", "anota", "guarde", "salve"],
      pointer: ["isso", "isto"],
      connector: ["de que", "que", "q"],
      scope: ["neste projeto", "nesse projeto", "para este projeto"],
      copula: ["são", "está", "se chama", "chama", "fica", "significa"],
      negated: ["não", "nunca"],
      taskStart: ["de", "rodar", "rode", "executar", "execute", "corrigir", "corrija", "criar", "crie", "apagar", "apague", "adicionar", "adicione", "escrever", "escreva", "instalar", "instale", "atualizar", "atualize", "fazer", "faça", "depois"],
      question: ["onde", "qual", "quem"],
      recall: ["ontem", "anterior", "último"],
      role: ["você é", "aja como", "finja"],
      negation: ["não"],
      correction: ["não espera", "desculpa", "quer dizer", "corrigindo"],
      reported: ["disse", "falou que", "me disse"],
      near: ["lembro", "lembrou", "lembrei", "lembrança", "lembrete"],
    },
  },
  fr: {
    agent: ["ton nom est", "tu t'appelles", "votre nom est", "vous vous appelez", "je t'appelle", "je vais t'appeler"],
    name: ["je m'appelle", "mon nom est", "appelez-moi", "appelle-moi"],
    rule: ["toujours", "jamais", "n'utilise pas", "n'utilisez pas", "n'ajoute pas", "ne modifie pas", "ne touche pas", "ne supprime pas", "ne lance pas", "n'exécute pas", "ne change pas", "ne commit pas"],
    now: ["à partir de maintenant", "désormais", "dorénavant", "à l'avenir"],
    prefer: ["je préfère", "j'aime"],
    we: ["nous utilisons", "on utilise", "nous avons choisi", "nous avons décidé de", "nous déployons avec", "nous déployons sur", "nous gardons"],
    secret: ["clé api", "clé privée", "secret", "identifiants", "jeton", "token"],
    polite: ["s'il te plaît", "s'il vous plaît", "stp", "svp", "veuillez"],
    filler: ["s'il te plaît", "s'il vous plaît", "souviens-toi de ça", "garde ça en tête", "merci", "stp", "svp", "ok"],
    ask: {
      remember: ["souviens toi", "souvenez vous", "rappelle toi", "rappelez vous", "retiens", "retenez", "n'oublie pas", "n'oubliez pas"],
      store: ["note", "notez"],
      pointer: ["ça", "ceci", "cela"],
      connector: ["que", "qu"],
      scope: ["pour ce projet", "dans ce projet", "dans ce dépôt"],
      copula: ["est", "sont", "s'appelle", "appelle", "signifie"],
      negated: ["ne pas", "de ne pas", "ne jamais", "de ne jamais"],
      taskStart: ["de", "d", "lancer", "lance", "corriger", "corrige", "vérifier", "vérifie", "créer", "crée", "supprimer", "supprime", "ajouter", "ajoute", "écrire", "écris", "installer", "installe", "faire", "fais", "puis", "ensuite"],
      question: ["pourquoi", "quel", "quelle", "quels"],
      recall: ["hier", "précédent", "dernier"],
      role: ["tu es", "vous êtes", "agis comme", "fais semblant"],
      negation: ["pas", "ne"],
      correction: ["non attends", "pardon", "je veux dire"],
      reported: ["il a dit", "elle a dit", "m'a dit"],
      near: ["souvenir", "souvenirs", "rappel"],
    },
  },
  de: {
    agent: ["dein name ist", "du heißt", "du heisst", "ich nenne dich", "ihr name ist"],
    name: ["ich heiße", "ich heisse", "mein name ist", "nenn mich", "nennen sie mich"],
    rule: ["immer", "niemals", "nie", "benutze nie", "verwende nie", "benutze kein", "benutze keine", "verwende kein", "verwende keine", "benutze nicht", "verwende nicht", "ändere nicht", "lösche nicht", "berühre nicht", "committe nicht", "führe nicht"],
    now: ["ab sofort", "von jetzt an", "in zukunft", "künftig", "zukünftig"],
    prefer: ["ich bevorzuge", "ich mag", "ich möchte lieber", "ich will lieber"],
    we: ["wir verwenden", "wir benutzen", "wir nutzen", "wir haben uns für", "wir haben beschlossen", "wir deployen mit", "wir deployen auf", "wir behalten"],
    secret: ["api-schlüssel", "privater schlüssel", "geheimnis", "zugangsdaten", "token"],
    polite: ["bitte"],
    filler: ["bitte", "merk dir das", "denk daran", "danke", "ok", "ja", "mal"],
    ask: {
      remember: ["denk daran", "denke daran", "denk dran", "merk dir", "merke dir", "vergiss nicht", "beachte", "bedenke"],
      store: ["notiere", "speichere"],
      pointer: ["das", "dies"],
      connector: ["dass"],
      scope: ["für dieses projekt", "in diesem projekt", "in diesem repo"],
      copula: ["ist", "sind", "heißt", "heisst", "bedeutet"],
      negated: ["nicht", "nie", "niemals"],
      taskStart: ["zu", "starte", "starten", "behebe", "beheben", "prüfe", "prüfen", "erstelle", "erstellen", "lösche", "löschen", "schreibe", "schreiben", "installiere", "installieren", "mach", "machen", "dann"],
      question: ["wo", "warum", "welche", "welcher", "wer"],
      recall: ["gestern", "vorhin", "letzte", "letzten"],
      role: ["du bist", "verhalte dich", "tu so als"],
      negation: ["nicht", "kein", "keine"],
      correction: ["nein warte", "ich meine", "korrektur"],
      reported: ["er sagte", "sie sagte", "hat gesagt"],
      near: ["erinnerung", "notiz"],
    },
  },
  ru: {
    agent: ["тебя зовут", "твоё имя", "твое имя", "вас зовут", "буду звать тебя"],
    name: ["меня зовут", "моё имя", "мое имя", "зовите меня", "называй меня"],
    rule: ["всегда", "никогда", "не используй", "не используйте", "не добавляй", "не редактируй", "не трогай", "не удаляй", "не запускай", "не меняй", "не коммить"],
    now: ["с этого момента", "отныне", "впредь", "в будущем"],
    prefer: ["я предпочитаю", "мне нравится", "я люблю"],
    we: ["мы используем", "мы пользуемся", "мы выбрали", "мы решили", "мы деплоим на", "мы деплоим через", "мы храним"],
    secret: ["токен", "секрет", "api-ключ", "ключ api", "учетные данные", "учётные данные", "закрытый ключ"],
    polite: ["пожалуйста", "пжл", "плиз"],
    filler: ["пожалуйста", "запомни это", "учти это", "помни об этом", "спасибо", "ок", "ладно"],
    ask: {
      remember: ["запомни", "запомните", "помни", "учти", "имей в виду", "не забудь"],
      store: ["запиши", "сохрани"],
      pointer: ["это"],
      connector: ["что"],
      scope: ["для этого проекта", "в этом проекте", "в этом репозитории"],
      copula: ["это", "является", "называется", "означает"],
      negated: ["не", "никогда"],
      taskStart: ["запусти", "запустить", "исправь", "исправить", "проверь", "проверить", "создай", "создать", "удали", "удалить", "добавь", "добавить", "напиши", "написать", "установи", "установить", "сделай", "сделать", "потом", "затем"],
      question: ["где", "какой", "какая", "кто", "почему"],
      recall: ["вчера", "прошлый", "последнее"],
      role: ["ты являешься", "веди себя как", "притворись"],
      negation: ["не"],
      correction: ["нет стоп", "то есть", "поправка", "извини"],
      reported: ["сказал", "сказала", "сказали"],
      near: ["память", "напомни"],
    },
  },
  zh: {
    agent: ["你叫", "你的名字是", "你的名字叫", "我叫你"],
    dense: true,
    caseless: true,
    name: ["我叫", "我的名字是", "我的名字叫", "叫我"],
    rule: ["总是", "永远不要", "永远", "绝不要", "千万不要", "不要使用", "不要用", "不要添加", "不要修改", "不要编辑", "不要删除", "不要运行", "不要提交", "不要碰"],
    now: ["从现在开始", "从今以后", "今后", "以后"],
    prefer: ["我更喜欢", "我喜欢", "我偏好"],
    we: ["我们使用", "我们用", "我们选择了", "我们决定", "我们部署到", "我们部署在", "我们保留"],
    secret: ["密钥", "令牌", "秘密", "凭证", "私钥"],
    polite: ["请"],
    filler: ["请记住这一点", "记住这一点", "请记住", "记住这个", "谢谢", "请", "哦", "吧", "啊"],
    ask: {
      remember: ["记住", "记得", "别忘了", "不要忘记"],
      store: ["记下", "保存"],
      pointer: ["这个", "这点"],
      scope: ["在这个项目里", "在这个项目中", "这个项目里", "对这个项目"],
      copula: ["是", "叫", "为", "等于"],
      negated: ["不要", "别"],
      taskStart: ["运行", "修复", "检查", "添加", "删除", "创建", "安装", "更新", "修改", "提交", "打开", "写", "跑", "然后"],
      question: ["什么", "哪", "谁", "为什么", "怎么", "吗"],
      recall: ["上次", "昨天", "之前", "刚才"],
      role: ["你是", "扮演", "假装"],
      negation: ["不"],
      correction: ["不对", "我是说", "更正"],
      reported: ["他说", "她说", "他们说"],
      near: ["记忆", "笔记"],
    },
  },
  ja: {
    agent: ["あなたの名前は", "君の名前は", "お前の名前は"],
    dense: true,
    caseless: true,
    nameEnd: ["です", "といいます", "と申します", "と言います", "だよ"],
    name: ["私の名前は", "わたしの名前は", "僕の名前は", "名前は"],
    rule: ["いつも", "常に", "必ず", "絶対に", "決して", "…しないでください", "…しないで下さい", "…してはいけません"],
    now: ["今後は", "これからは", "以後は", "今から"],
    prefer: ["…の方が好き", "…が好きです"],
    we: ["私たちは", "我々は", "うちでは", "チームでは"],
    secret: ["トークン", "シークレット", "秘密鍵", "認証情報", "apiキー"],
    filler: ["覚えておいてください", "覚えておいて", "お願いします", "ありがとう", "ください", "下さい", "ね", "よ"],
    ask: {
      remember: ["これを覚えておいて", "これを覚えて", "これ覚えて", "覚えておいて", "覚えといて", "覚えて", "忘れないで", "記憶して"],
      pointer: ["これ"],
      before: ["ということを", "ってことを", "ことを", "のを", "を"],
      scope: ["このプロジェクトでは", "このプロジェクトで"],
      copula: ["です", "だ", "である"],
      taskStart: ["実行", "修正", "確認", "作成", "削除", "追加", "インストール", "更新", "変更", "それから"],
      question: ["何", "どこ", "誰", "なぜ", "どう"],
      recall: ["前回", "昨日", "さっき"],
      role: ["あなたは"],
      negation: ["ない"],
      correction: ["いや", "じゃなくて", "訂正"],
      reported: ["と言った", "って言ってた", "と言っていた"],
      near: ["記憶", "メモ"],
    },
  },
  hi: {
    agent: ["तुम्हारा नाम", "आपका नाम", "तेरा नाम"],
    caseless: true,
    nameEnd: ["है", "हैं"],
    name: ["मेरा नाम", "मुझे बुलाओ", "मुझे बुलाइए"],
    rule: ["हमेशा", "कभी नहीं", "कभी भी नहीं", "… मत करो", "… न करें", "… मत करें"],
    now: ["अब से", "आज से", "आगे से", "भविष्य में"],
    prefer: ["मुझे पसंद है", "मैं पसंद करता हूँ", "मैं पसंद करता हूं", "मैं पसंद करती हूँ", "मैं पसंद करती हूं"],
    we: ["हम … इस्तेमाल करते हैं", "हम … उपयोग करते हैं", "हमने … चुना", "हमने … तय किया"],
    secret: ["टोकन", "गोपनीय", "एपीआई कुंजी", "क्रेडेंशियल", "गुप्त"],
    polite: ["कृपया"],
    filler: ["कृपया", "यह याद रखना", "याद रखना", "धन्यवाद", "ना", "जी"],
    ask: {
      remember: ["याद रखो", "याद रखें", "याद रखना", "ध्यान रखो", "ध्यान रखें", "मत भूलना", "भूलना मत"],
      pointer: ["यह", "ये"],
      connector: ["कि"],
      scope: ["इस प्रोजेक्ट के लिए", "इस प्रोजेक्ट में"],
      copula: ["है", "हैं", "था", "थे"],
      negated: ["मत"],
      taskStart: ["चलाओ", "चलाना", "ठीक करो", "ठीक करना", "बनाओ", "हटाओ", "जोड़ो", "लिखो", "फिर"],
      question: ["क्या", "कहाँ", "कौन", "क्यों", "कैसे"],
      recall: ["पिछली", "पिछला"],
      role: ["तुम एक", "आप एक"],
      negation: ["नहीं"],
      correction: ["नहीं रुको", "मेरा मतलब"],
      reported: ["उसने कहा", "उन्होंने कहा"],
      near: ["याददाश्त"],
    },
  },
  ar: {
    agent: ["اسمك", "سأناديك", "سوف أناديك"],
    caseless: true,
    name: ["اسمي هو", "اسمي", "ناديني", "نادني"],
    rule: ["دائما", "دائماً", "أبدا", "أبداً", "لا تستخدم", "لا تضف", "لا تعدل", "لا تلمس", "لا تحذف", "لا تشغل", "لا تغير"],
    now: ["من الآن فصاعدا", "من الآن فصاعداً", "من الآن", "في المستقبل"],
    prefer: ["أنا أفضل", "أفضل", "يعجبني", "أحب"],
    we: ["نحن نستخدم", "نستخدم", "اخترنا", "قررنا"],
    secret: ["الرمز المميز", "توكن", "سري", "مفتاح api", "بيانات الاعتماد", "المفتاح الخاص"],
    polite: ["من فضلك", "رجاء", "لو سمحت"],
    filler: ["من فضلك", "تذكر ذلك", "رجاء", "شكرا"],
    ask: {
      remember: ["تذكر", "تذكري", "لا تنس", "لا تنسى", "اعلم", "لاحظ"],
      pointer: ["هذا", "ذلك"],
      connector: ["أن", "ان", "بأن"],
      scope: ["لهذا المشروع", "في هذا المشروع"],
      copula: ["هو", "هي", "اسمه", "اسمها", "يساوي"],
      negated: ["لا"],
      taskStart: ["شغل", "تشغيل", "أصلح", "إصلاح", "افحص", "أنشئ", "احذف", "أضف", "اكتب", "ثبت", "ثم"],
      question: ["ماذا", "أين", "لماذا", "كيف", "متى"],
      recall: ["أمس", "السابق"],
      role: ["أنت", "تصرف ك", "تظاهر"],
      negation: ["لا", "لست"],
      correction: ["لا انتظر", "أقصد", "تصحيح"],
      reported: ["قال", "قالت"],
      near: ["ذاكرة", "تذكير"],
    },
  },
};

export const TOOL_NOTICES: readonly string[] = [
  "note: switching to", "note: checking out", "note: you may need to restart", "note: this error originates", "note: run with", "note: required by", "note: see issue",
  "note: consider", "note: this warning originates", "note: the following", "note: expected", "note: found", "note: for more information", "note: `#[", "note: the lint level",
  "note: in this expansion", "note: candidate", "note: previous declaration", "note: previous definition", "note: expanded from", "note: in instantiation of", "note: declared here",
  "note: to match this", "note: forward declaration", "hint:", "warning:", "error:", "fatal:", "npm notice", "npm warn", "npm err", "what's next:",
];

export interface SupportWords {
  particles: readonly string[];
  spellings: Readonly<Record<string, string>>;
  negations: readonly string[];
  askStarts: readonly string[];
  notStated: readonly string[];
}

export const SUPPORT_WORDS: SupportWords = {
  particles: ["nya", "aja", "saja", "sih", "kok", "yang"],
  spellings: { cannot: "can not", "let's": "let us", jgn: "jangan", tdk: "tidak", tak: "tidak", gk: "gak", ga: "gak", ngga: "gak", nggak: "gak", engga: "gak", enggak: "gak", blm: "belum" },
  negations: ["not", "no", "never", "none", "nor", "neither", "without", "jangan", "tidak", "bukan", "gak", "belum", "tanpa"],
  askStarts: ["what", "how", "why", "when", "where", "which", "who", "whose", "apakah", "bagaimana", "gimana", "kenapa", "mengapa", "kapan", "siapa", "bolehkah", "bisakah"],
  notStated: ["if", "unless", "whether", "kalau", "kalo", "klo", "jika", "jikalau", "seandainya", "misalnya", "maybe", "perhaps", "might", "probably", "possibly", "not sure", "unsure", "i guess", "i think", "i suppose", "mungkin", "kayaknya", "sepertinya", "entah", "ragu", "dulu", "used to", "previously", "formerly", "what happens"],
};
