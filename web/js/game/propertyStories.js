// Fiecare rând corespunde unui rând din planșa grafică. Modul de joc nu schimbă ID-ul acțiunii.
const sheets = [
  ['miniaturi', [
    ['national_1', 'national_2', 'national_3', 'national_4'],
    ['national_5', 'national_10', 'national_9', 'national_17'],
    ['national_14', 'national_13', 'kandia', 'comtim'],
    ['electromotor', 'unirii', 'televiziune', 'aviatica'],
  ]],
  ['miniaturi-atelier', [
    ['azur', 'unu_iunie', 'guban', 'telefoane'],
    ['padurea_verde', 'poli', 'prichindel', 'ohm'],
    ['memorii', 'dura', 'helicon', 'timisoreana'],
    ['national_32', 'national_27', 'national_26', 'national_33'],
  ]],
  ['miniaturi-oras', [
    ['lipscani', 'maria', 'circumvalatiunii', 'atelier_cfr'],
    ['calea_sagului', 'piata_romana', 'metalo_tim', 'piata_victoriei'],
    ['taberei', 'lahovary', 'continental', 'celuloza'],
    ['ambasador', 'umt', 'solventul', 'national_30'],
  ]],
  ['miniaturi-uzine', [
    ['national_6', 'national_7', 'national_8'],
    ['national_11', 'national_12', 'national_15'],
    ['national_16', 'national_18', 'national_19'],
  ]],
  ['miniaturi-national', [
    ['national_20', 'national_21', 'national_22'],
    ['national_23', 'national_24', 'national_25'],
    ['national_28', 'national_29', 'national_31'],
  ]],
];

const frames = new Map();
for (const [file, rows] of sheets) {
  rows.forEach((row, y) => row.forEach((id, x) => {
    frames.set(id, { src: `assets/${file}.webp`, columns: row.length, rows: rows.length, x, y });
  }));
}

export function propertyFrame(id) {
  return frames.get(id) ?? null;
}

export function propertyMiniature(id) {
  const frame = propertyFrame(id);
  if (!frame) return null;
  const { src, x, y, columns, rows } = frame;
  return {
    backgroundImage: `url("${src}")`,
    backgroundSize: `${columns * 100}% ${rows * 100}%`,
    backgroundPosition: `${x * 100 / (columns - 1)}% ${y * 100 / (rows - 1)}%`,
  };
}

export const PROPERTY_STORIES = {
  "kandia": [
    "🍫",
    "Fondată în 1890 ca prima fabrică de bomboane din Timișoara și redenumită Kandia în 1917, a devenit cel mai celebru producător de ciocolată și produse zaharoase din vestul țării, fiind privatizată și modernizată în anii '90."
  ],
  "unu_iunie": [
    "🧵",
    "Întreprindere de tradiție a industriei textile timișorene, specializată în tricotaje și confecții de serie mare pentru piața internă și export, reorganizată ca societate pe acțiuni în perioada tranziției din anii '90."
  ],
  "comtim": [
    "🐖",
    "Cel mai mare complex agroindustrial și combinat de prelucrare a cărnii din România și Europa de Sud-Est, adevărat gigant economic al Timișoarei cu rețea proprie de ferme, abatoare și export masiv în anii '90."
  ],
  "azur": [
    "🎨",
    "Cu rădăcini industriale din perioada interbelică (1922), uzina chimică din Timișoara s-a impus ca lider național în producția de lacuri, vopsele, rășini sintetice și detergenți pe parcursul anilor '90."
  ],
  "umt": [
    "⚙️",
    "Uzinele Mecanice Timișoara, unul dintre cei mai mari coloși ai industriei grele bănățene, producător de utilaje metalurgice, macarale și echipamente industriale complexe, intrat în proces de restructurare în anii '90."
  ],
  "solventul": [
    "🧪",
    "Fondată în 1869 ca rafinărie de spirt și transformată ulterior în combinat petrochimic major al Timișoarei, a fost un pilon al industriei chimice românești până la declinul industrial de la finalul anilor '90."
  ],
  "poli": [
    "⚽",
    "Politehnica Timișoara: clubul studențesc își are rădăcinile în 1920, iar Societatea Sportivă Politehnica s-a constituit oficial la 4 decembrie 1921. Echipa de fotbal a devenit unul dintre simbolurile orașului.",
    "https://arhiva.upt.ro/Informatii_UPT_1632_ro.html"
  ],
  "electromotor": [
    "⚙️",
    "Electromotor Timișoara: uzină cu rădăcini în fabricile Friedrich și Britania, reunite în 1944. A produs motoare electrice, echipamente industriale și ventilatoare; în anii 1990 a funcționat ca societate pe acțiuni.",
    "https://legislatie.just.ro/Public/FormaPrintabila/00000G0GRX6FNF08YRY0VPPBT9C3VKPD"
  ],
  "helicon": [
    "📰",
    "Helicon Banat, Timișoara, a editat și imprimat jocul Privatizare. Fosta Întreprindere Poligrafică „Banatul”, unde s-au tipărit și Piticot sau Dacii și Romanii, a devenit Helicon Banat S.A. în 1991.",
    "https://legislatie.just.ro/public/DetaliiDocument/1656"
  ],
  "televiziune": [
    "📺",
    "Televiziunea Liberă Timișoara a fost înființată la 22 decembrie 1989, pentru a prezenta imagini ale evenimentelor din oraș. În joc, Televiziune dezvoltă studiouri locale, teritoriale și prin satelit.",
    "https://www.g4media.ro/povestea-primei-televiziuni-libere-din-romania-infiintata-la-timisoara-chiar-in-decembrie-1989-fiecare-a-adus-de-acasa-ce-credea-ca-e-necesar-casete-aparate-video-cabluri-trepieduri-lumini-be.html"
  ],
  "timisoreana": [
    "🧥",
    "Timișoara are o tradiție a berii din 1718, când este atestată o fabrică de bere în oraș. Pe cartonașul Timișoreana din joc apar sectoare de îmbrăcăminte, aparate electrice și bijuterii.",
    "https://spotlight-timisoara.eu/pf/fabrica-de-bere/"
  ],
  "unirii": [
    "💊",
    "Piața Unirii din Timișoara, numită odinioară Domplatz, apare pe un plan din 1733 și este cunoscută pentru clădirile sale baroce. În joc, Unirii cuprinde o farmacie și o cofetărie.",
    "https://spotlight-timisoara.eu/pf/piata-unirii-sf-treime/"
  ],
  "padurea_verde": [
    "🌳",
    "Pădurea Verde este un loc îndrăgit de agrement din Timișoara, lângă Muzeul Satului Bănățean, deschis în aer liber în 1971. Restaurantul „La Pădurea Verde” a găzduit mese și evenimente în oraș.",
    "https://www.timisoreni.ro/despre/restaurant-la-padurea-verde/"
  ],
  "lipscani": [
    "🍽️",
    "Lipscani evocă vechiul centru negustoresc al Bucureștiului, cunoscut pentru prăvălii și comerț. Numele vine de la negustorii legați de târgurile din Leipzig, numit odinioară Lipsca. În joc găsim un bar și un restaurant.",
    "https://www.pmb.ro/"
  ],
  "maria": [
    "🏙️",
    "Piața Sfânta Maria din Timișoara este un nod de tramvaie și un loc important al Revoluției din decembrie 1989. Monumentul Sfânta Maria din piață a fost ridicat în 1906.",
    "https://heritageoftimisoara.ro/ro/cladiri/Elisabetin/adresa/Sf%C3%A2nta%2BMaria/%28monum.%29"
  ],
  "circumvalatiunii": [
    "🏨",
    "Circumvalațiunii este o arteră cunoscută a Timișoarei, în apropierea unor foste zone industriale și comerciale. Pe tabla jocului, acțiunea include un complex de fizioterapie și un hotel.",
    "https://www.primariatm.ro/anunturi/etapa1/2026/07/07/puz-elaborare-puz---restructurarea-zonelor-cu-caracter-industrial-centrale-zona-mixta---dezvoltare-proiect-imobiliar-mixt-incluzand-locuinte-colective-si-servicii-str--circumvalatiunii-nr--35"
  ],
  "ohm": [
    "🔌",
    "OHM poartă numele unității de măsură a rezistenței electrice. În joc, firma dezvoltă micromotoare, prototipuri și aparate de măsură, evocând tradiția electrotehnică a Timișoarei.",
    "https://www.bipm.org/en/si-base-units/ohm"
  ],
  "atelier_cfr": [
    "🚂",
    "Atelierele feroviare din Timișoara reparau locomotive, vagoane și alte materiale rulante. O istorie a tehnicii românești datează atelierul de reparații din 1858.",
    "https://academiaromana.ro/sectii/sectia08_tehnica/doc2020/IstoriaTehnicii/24IstoriaTehnicii-Vol1.pdf"
  ],
  "calea_sagului": [
    "⛸️",
    "Calea Șagului este una dintre arterele importante ale Timișoarei, asociată cu un cartier de locuințe, fabrici și spații comerciale. În joc, acțiunea cuprinde un bloc pentru turiști și o sală de patinaj.",
    "https://www.primariatm.ro/hcl/2025/715"
  ],
  "piata_romana": [
    "🧵",
    "Piața Romană este un nume cunoscut atât în București, cât și în Timișoara, unde se află un corp al Liceului William Shakespeare. În joc, acțiunea include o casă, o agenție de turism și o croitorie de lux.",
    "https://www.primariatm.ro/hcl/2018/116"
  ],
  "metalo_tim": [
    "🔨",
    "METALTIM S.A., înmatriculată în Timișoara în 1991, are rădăcini în comerțul cu produse industriale; ulterior s-a orientat și către spații comerciale. În joc, Metalo-Tim dezvoltă construcții pentru sere și containere.",
    "https://cceuro.ro/termeni-si-conditii/"
  ],
  "piata_victoriei": [
    "🛍️",
    "Piața Victoriei, între Operă și Catedrală, este inima Timișoarei și un loc emblematic al Revoluției: la 20 decembrie 1989, orașul a fost proclamat liber de la balconul Operei.",
    "https://spotlight-timisoara.eu/pf/cladirea-operei-a-teatrelor/"
  ],
  "taberei": [
    "🌷",
    "Drumul Taberei este un cartier bucureștean dezvoltat în special în anii 1960–1970, cu magazine și piețe de cartier. În joc, Taberei cuprinde o casă cu grădină, locuințe și o casă de odihnă.",
    "https://ro.wikipedia.org/wiki/Drumul_Taberei"
  ],
  "aviatica": [
    "✈️",
    "Aviatica aduce pe tablă zborurile cu elicopterul, avionul particular și transportul aerian. Timișoara are o istorie aeronautică bogată: aeroportul provizoriu al orașului a fost inaugurat în 1935.",
    "https://www.radiotimisoara.ro/fara-categorie/foto-spectacol-aviatic-la-aniversarea-aeroportului-international-traian-vuia-din-timisoara-56108.html"
  ],
  "memorii": [
    "💾",
    "Fabrica de Memorii din Timișoara producea componente pentru calculatoare, inclusiv memorii cu ferite pentru FELIX. Devenită fabrică autonomă în 1976, a făcut parte din istoria industriei românești de calculatoare.",
    "https://cronica-it.github.io/evenimente/1976/fabrica-de-memorii-timisoara/"
  ],
  "prichindel": [
    "🧸",
    "Prichindel amintește de lumea copiilor: la Timișoara, un complex cu acest nume vindea încă din 1961 îmbrăcăminte, încălțăminte și tricotaje pentru cei mici.",
    "https://www.bibliotecadeva.ro/periodice/scinteiapi/1961/04/scinteia_pionierului_1961_04_17.pdf"
  ],
  "lahovary": [
    "🏡",
    "Piața Lahovary din cartierul Elisabetin, Timișoara, se numește astăzi Piața Nicolae Bălcescu. Biserica romano-catolică din piață a fost construită între 1912 și 1919. În joc, Lahovary are o pensiune și o mezelărie.",
    "https://cjraetm.ro/alemele/cli/moisil.pdf"
  ],
  "guban": [
    "👞",
    "Guban, Timișoara: Blaziu Guban a pornit cu produse pentru îngrijirea încălțămintei și a înființat societatea în 1937. În 1952 a donat-o statului, iar din 1959 fabrica a produs pantofii eleganți deveniți renumiți.",
    "https://guban.ro/pages/despre-noi"
  ],
  "telefoane": [
    "☎️",
    "Rețeaua și prima centrală telefonică din Timișoara au fost instalate în 1881. În joc, Telefoane dezvoltă centrale urbane și interurbane.",
    "https://www.timisoara-info.ro/infocentru/premiereletimi%C8%99oarei"
  ],
  "continental": [
    "🏨🌊✨",
    "Continental Hotels S.A., lanț hotelier românesc, a fost înființat în 1991 și privatizat în 1995. Grand Hotel Continental București se află pe Calea Victoriei, într-o clădire din 1886. La Cluj, fostul Continental a fost inițial Hotel New York. Hotelul Continental din Timișoara (1971) nu a intrat efectiv în rețea.",
    "https://continentalhotels.ro/corporate"
  ],
  "celuloza": [
    "📜",
    "În joc, Celuloza produce hârtie și carton. La Timișoara, Celuloză și Oțel a fost înființată în 1992 și colectează materiale reciclabile, inclusiv hârtie, carton și metale.",
    "https://celulozasiotel.ro/despre-noi/"
  ],
  "dura": [
    "🔋",
    "Dura, Timișoara: fabrica de baterii și produse electrotehnice datează din 1920–1921, potrivit unor surse diferite. În 1930 a fuzionat cu Lumina; naționalizată în 1948, a devenit Electrobanat, iar din 1990 ELBA. Secția de baterii a revenit ulterior la numele Dura.",
    "https://www.elba.ro/companie/istoric/"
  ],
  "ambasador": [
    "🛎️",
    "Hotelul Ambasador din București este o clădire interbelică de pe bulevardul Magheru. În 2024, hotelul a anunțat întreruperea activității pentru modernizare. În joc, Ambasador include hotel, restaurant, bar și club.",
    "https://www.ambasador.ro/hotel-4-stele-confort-la-hotel-ambasador-2024/"
  ]
};
