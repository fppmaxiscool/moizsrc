/* ============================================================================
   ChessLens — Game Review
   ----------------------------------------------------------------------------
   A fully client-side Chess.com game reviewer.

   Components in this file:
     1. Configuration, UI state and embedded assets
     2. Chess.com public API loading and recent-game library
     3. PGN parsing and move/position reconstruction
     4. A tactical, piece-square-table chess engine with 2-ply search and
        capture quiescence (no external Stockfish binary required)
     5. Move classification, accuracy and opening-book detection
     6. Custom Unicode chessboard, evaluation bar and SVG arrows
     7. Coach David: local explanations plus Gemini 2.5 Flash commentary
     8. Kokoro local voice narration with Heart and Onyx

   NOTE ON THE API KEY
   Gemini coaching is optional. Put your own key in a local config.js:
     window.CHESSLENS_CONFIG = { geminiApiKey: 'YOUR_KEY' };
   config.js is not committed. Without a key, ChessLens uses the local
   coach for every explanation. Never expose a real key in a public
   repository; for a public deployment, proxy Gemini through a server.
   ========================================================================== */

'use strict';

/* ============================================================================
   1. Configuration and shared state
   ========================================================================== */

const CHESSLENS_CONFIG = window.CHESSLENS_CONFIG || {};
const GEMINI_API_KEY = String(CHESSLENS_CONFIG.geminiApiKey || '').trim();
const GEMINI_MODEL = 'gemini-2.5-flash';
const GEMINI_ENDPOINT = GEMINI_API_KEY
  ? `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`
  : '';
const KOKORO_LIBRARY_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';
const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const KOKORO_DTYPE = 'q8';
const KOKORO_CACHE_VERSION = 'v1';
const KOKORO_CACHE_DB = 'chesslens-kokoro-audio';
const KOKORO_CACHE_STORE = 'audio';
const KOKORO_CACHE_LIMIT = 60;
const KOKORO_CACHE_MEMORY_LIMIT = 12;
const KOKORO_VOICES = Object.freeze([
  {
    id: 'af_heart',
    name: 'Heart',
    label: 'Heart · warm and natural'
  },
  {
    id: 'am_onyx',
    name: 'Onyx',
    label: 'Onyx · deep and natural'
  }
]);
const DEFAULT_KOKORO_VOICE = 'af_heart';
const VOICE_SAMPLE_TEXT = 'I’m your coach. Let’s find the moves that matter in your game.';

const GEMINI_SYSTEM_PROMPT = `You are Coach David, a warm but sharp chess coach reviewing a student's real game.

Reply with exactly one or two very short sentences, ideally 12-30 words total. Sentence one gives the single most important idea about the move. Address the student as "you" when they made the move; call the other side "your opponent". Use concrete pieces and squares. No greeting, no student name, no markdown, no emojis, no engine jargon, no evaluation numbers, and no generic filler. Never invent tactics. Never write more than two sentences.

If the supplied classification is Inaccuracy, Mistake or Blunder, you MUST use the second sentence to tell the student what to play instead, naming the supplied better move and what it achieves. For a Good move, name the better move if one is supplied. Never suggest an alternative for a Brilliant, Great, Best or Book move unless the facts explicitly provide one.`;

const LESSON_THEMES = Object.freeze({
  tactics: {
    label: 'tactics and loose pieces',
    title: 'Stop leaving pieces loose',
    focus: 'Before every move, scan every enemy check, capture and threat.',
    checklist: [
      'Check all checks, captures and threats first',
      'Before moving a piece, ask what can capture it',
      'Slow down when the position becomes sharp'
    ]
  },
  king: {
    label: 'king safety',
    title: 'Make king safety a habit',
    focus: 'Check your king before you start an attack.',
    checklist: [
      'Castle before the centre opens',
      'Avoid unnecessary pawn moves near your king',
      'Look for enemy checks before every move'
    ]
  },
  opening: {
    label: 'opening development',
    title: 'Build a safer opening',
    focus: 'Develop your pieces and castle before hunting for tactics.',
    checklist: [
      'Develop a new piece on most opening moves',
      'Fight for the centre before attacking',
      'Castle before move ten when possible'
    ]
  },
  endgame: {
    label: 'endgame decisions',
    title: 'Sharpen your endgame',
    focus: 'Activate your king and calculate pawn races carefully.',
    checklist: [
      'Bring your king towards the action',
      'Count pawn moves before trading pieces',
      'Stop and calculate before entering a race'
    ]
  },
  positional: {
    label: 'piece activity',
    title: 'Give every piece a job',
    focus: 'Improve your worst-placed piece before starting a plan.',
    checklist: [
      'Find your least active piece first',
      'Improve it before forcing the position',
      'Check your opponent’s best reply every move'
    ]
  },
  clean: {
    label: 'decision quality',
    title: 'A clean game — keep the edge',
    focus: 'Keep checking forcing replies and use your time on critical moves.',
    checklist: [
      'Keep scanning checks, captures and threats',
      'Stay patient in good positions',
      'Use your clock on every critical decision'
    ]
  }
});

const LESSON_SYSTEM_PROMPT = `You are Coach David, writing a short end-of-game lesson for a chess student.

Use only the supplied, verified engine facts. Never invent a move, tactic, threat, evaluation or statistic. The lesson must be based on the student's mistakes and must explicitly explain what they should have done differently, using only the supplied better moves. If there were no costly errors, say so honestly and focus on what to keep doing. Address the student as "you". Be warm, direct and specific. No engine jargon, no evaluation numbers, no markdown, no greetings.

Return JSON with exactly these fields:
- "title": a specific lesson title, 3-6 words
- "summary": 2 short sentences, maximum 55 words total
- "focus": one practical sentence, maximum 18 words
- "checklist": exactly 3 short imperative tips, maximum 8 words each`;

const CHESS_MODULE_URLS = [
  'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js',
  'https://unpkg.com/chess.js@1.4.0/dist/esm/chess.js',
  'https://esm.sh/chess.js@1.4.0'
];

const STOCKFISH_VERSION = '16.0.0';
const STOCKFISH_SOURCES = [
  {
    js: `https://cdn.jsdelivr.net/npm/stockfish@${STOCKFISH_VERSION}/src/stockfish-nnue-16-single.js`,
    wasm: `https://cdn.jsdelivr.net/npm/stockfish@${STOCKFISH_VERSION}/src/stockfish-nnue-16-single.wasm`
  },
  {
    js: `https://unpkg.com/stockfish@${STOCKFISH_VERSION}/src/stockfish-nnue-16-single.js`,
    wasm: `https://unpkg.com/stockfish@${STOCKFISH_VERSION}/src/stockfish-nnue-16-single.wasm`
  }
];

const CHESS_COM_API = 'https://api.chess.com/pub';
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MATE_SCORE = 10000;
const SEARCH_DEPTH = 2;
const QUIESCENCE_DEPTH = 0;
const BOOK_MAX_PLIES = 18;
const MAX_RECENT_GAMES = 24;
const GEMINI_CACHE_KEY = 'chesslens:gemini-cache:v2';
const LESSON_CACHE_KEY = 'chesslens:lesson-cache:v2';
const VOICE_ENABLED_KEY = 'chesslens:voice-enabled';
const KOKORO_VOICE_KEY = 'chesslens:kokoro-voice';
const KOKORO_NOTICE_KEY = 'chesslens:kokoro-download-notice';
const LAST_USERNAME_KEY = 'chesslens:last-username';

const CLASSIFICATIONS = Object.freeze({
  brilliant: {
    id: 'brilliant',
    label: 'Brilliant',
    mark: '!!',
    color: '#1da99d',
    title: 'A brilliant sacrifice!',
    accuracy: 100
  },
  great: {
    id: 'great',
    label: 'Great',
    mark: '!',
    color: '#5b95d6',
    title: 'A critical find',
    accuracy: 100
  },
  best: {
    id: 'best',
    label: 'Best',
    mark: '★',
    color: '#81b64c',
    title: 'The engine’s top choice',
    accuracy: 100
  },
  excellent: {
    id: 'excellent',
    label: 'Excellent',
    mark: '✓',
    color: '#9dbb60',
    title: 'An excellent decision',
    accuracy: 95
  },
  good: {
    id: 'good',
    label: 'Good',
    mark: '✓',
    color: '#7f9c78',
    title: 'A solid move',
    accuracy: 85
  },
  book: {
    id: 'book',
    label: 'Book',
    mark: '▤',
    color: '#c7a16b',
    title: 'Opening theory',
    accuracy: 90
  },
  inaccuracy: {
    id: 'inaccuracy',
    label: 'Inaccuracy',
    mark: '?!',
    color: '#f2c94c',
    title: 'A small inaccuracy',
    accuracy: 65
  },
  mistake: {
    id: 'mistake',
    label: 'Mistake',
    mark: '?',
    color: '#f2994a',
    title: 'A costly mistake',
    accuracy: 40
  },
  blunder: {
    id: 'blunder',
    label: 'Blunder',
    mark: '??',
    color: '#e8503a',
    title: 'A painful blunder',
    accuracy: 15
  }
});

const GRADE_ORDER = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'blunder'];
const GRADE_ARROW_KEYS = new Set(['inaccuracy', 'mistake', 'blunder']);
const GRADE_STAT_ORDER = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'inaccuracy', 'mistake', 'blunder'];

const PIECE_GLYPHS = Object.freeze({
  k: '♚\uFE0E',
  q: '♛\uFE0E',
  r: '♜\uFE0E',
  b: '♝\uFE0E',
  n: '♞\uFE0E',
  p: '♟\uFE0E'
});

const PIECE_NAMES = Object.freeze({
  k: 'king',
  q: 'queen',
  r: 'rook',
  b: 'bishop',
  n: 'knight',
  p: 'pawn'
});

const PIECE_VALUES = Object.freeze({ p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 });
const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const SIDE_NAMES = { w: 'White', b: 'Black' };

const OPENING_LINES = [
  'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O',
  'e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6 Bxc6 dxc6 dxe5 Nf5',
  'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O',
  'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6 e5 Qe7',
  'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5 Bd3 Bd6',
  'e4 e5 Nc3 Nf6 f4 d5 fxe5 Nxe4 Nf3 Be7',
  'e4 e5 f4 exf4 Nf3 g5 h4 g4 Ne5 Nf6',
  'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6',
  'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6 Nc3 Bg7 Be3 Nf6',
  'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nc3 Qc7',
  'e4 c5 c3 Nf6 e5 Nd5 d4 cxd4 Nf3 Nc6',
  'e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5 Nf3 Nc6',
  'e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3 Bxc3+ bxc3 Ne7',
  'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6',
  'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6',
  'e4 Nf6 e5 Nd5 d4 d6 Nf3 dxe5 Nxe5 c6',
  'e4 g6 d4 Bg7 Nc3 d6 Be3 a6 Qd2 b5',
  'e4 a6 d4 b5 Nf3 Bb7 Bd3 e6 O-O c5',
  'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6',
  'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5 e3 e6',
  'd4 d5 c4 Bf5 Nc3 e6 Nf3 Nf6 Bg5 Be7',
  'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5',
  'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5 Nf3 c5',
  'd4 Nf6 c4 e6 Nf3 b6 g3 Bb7 Bg2 Be7 O-O O-O',
  'd4 Nf6 c4 c5 d5 b5 cxb5 a6 bxa6 Bxa6',
  'd4 f5 g3 Nf6 Bg2 e6 Nf3 Be7 O-O O-O c4 d6',
  'd4 e6 c4 f5 Nc3 Nf6 g3 Be7 Bg2 O-O',
  'c4 e5 Nc3 Nf6 g3 d5 cxd5 Nxd5 Bg2 Nb6',
  'c4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7 Nf3 Nf6 O-O O-O',
  'c4 Nf6 Nc3 e6 d4 Bb4 e3 O-O Bd3 d5',
  'Nf3 d5 g3 Nf6 Bg2 e6 O-O Be7 d3 O-O',
  'Nf3 Nf6 g3 d5 Bg2 c6 O-O Bg4 d3 Nbd7',
  'b3 e5 Bb2 Nc6 e3 Nf6 Bb5 Bd6'
];

const OPENING_BOOK = buildOpeningBook(OPENING_LINES);

const PST = {
  p: [
      0,  0,  0,  0,  0,  0,  0,  0,
     50, 50, 50, 50, 50, 50, 50, 50,
     10, 10, 20, 30, 30, 20, 10, 10,
      5,  5, 10, 25, 25, 10,  5,  5,
      0,  0,  0, 20, 20,  0,  0,  0,
      5, -5,-10,  0,  0,-10, -5,  5,
      5, 10, 10,-20,-20, 10, 10,  5,
      0,  0,  0,  0,  0,  0,  0,  0
  ],
  n: [
    -50,-40,-30,-30,-30,-30,-40,-50,
    -40,-20,  0,  0,  0,  0,-20,-40,
    -30,  0, 10, 15, 15, 10,  0,-30,
    -30,  5, 15, 20, 20, 15,  5,-30,
    -30,  0, 15, 20, 20, 15,  0,-30,
    -30,  5, 10, 15, 15, 10,  5,-30,
    -40,-20,  0,  5,  5,  0,-20,-40,
    -50,-40,-30,-30,-30,-30,-40,-50
  ],
  b: [
    -20,-10,-10,-10,-10,-10,-10,-20,
    -10,  0,  0,  0,  0,  0,  0,-10,
    -10,  0,  5, 10, 10,  5,  0,-10,
    -10,  5,  5, 10, 10,  5,  5,-10,
    -10,  0, 10, 10, 10, 10,  0,-10,
    -10, 10, 10, 10, 10, 10, 10,-10,
    -10,  5,  0,  0,  0,  0,  5,-10,
    -20,-10,-10,-10,-10,-10,-10,-20
  ],
  r: [
      0,  0,  0,  0,  0,  0,  0,  0,
      5, 10, 10, 10, 10, 10, 10,  5,
     -5,  0,  0,  0,  0,  0,  0, -5,
     -5,  0,  0,  0,  0,  0,  0, -5,
     -5,  0,  0,  0,  0,  0,  0, -5,
     -5,  0,  0,  0,  0,  0,  0, -5,
     -5,  0,  0,  0,  0,  0,  0, -5,
      0,  0,  0,  5,  5,  0,  0,  0
  ],
  q: [
    -20,-10,-10, -5, -5,-10,-10,-20,
    -10,  0,  0,  0,  0,  0,  0,-10,
    -10,  0,  5,  5,  5,  5,  0,-10,
     -5,  0,  5,  5,  5,  5,  0, -5,
      0,  0,  5,  5,  5,  5,  0, -5,
    -10,  5,  5,  5,  5,  5,  0,-10,
    -10,  0,  5,  0,  0,  0,  0,-10,
    -20,-10,-10, -5, -5,-10,-10,-20
  ],
  kMid: [
    -30,-40,-40,-50,-50,-40,-40,-30,
    -30,-40,-40,-50,-50,-40,-40,-30,
    -30,-40,-40,-50,-50,-40,-40,-30,
    -30,-40,-40,-50,-50,-40,-40,-30,
    -20,-30,-30,-40,-40,-30,-30,-20,
    -10,-20,-20,-20,-20,-20,-20,-10,
     20, 20,  0,  0,  0,  0, 20, 20,
     20, 30, 10,  0,  0, 10, 30, 20
  ],
  kEnd: [
    -50,-40,-30,-20,-20,-30,-40,-50,
    -30,-20,-10,  0,  0,-10,-20,-30,
    -30,-10, 20, 30, 30, 20,-10,-30,
    -30,-10, 30, 40, 40, 30,-10,-30,
    -30,-10, 30, 40, 40, 30,-10,-30,
    -30,-10, 20, 30, 30, 20,-10,-30,
    -30,-30,  0,  0,  0,  0,-30,-30,
    -50,-30,-30,-30,-30,-30,-30,-50
  ]
};

const DEMO_GAME = Object.freeze({
  source: 'demo',
  url: '',
  uuid: 'chesslens-opera-game',
  time_control: '—',
  time_class: 'classical',
  rated: false,
  end_time: null,
  rules: 'chess',
  white: { username: 'Paul Morphy', rating: null, result: 'win' },
  black: { username: 'Duke Karl / Count Isouard', rating: null, result: 'checkmated' },
  pgn: `[Event "Paris Opera Game"]
[Site "Paris FRA"]
[Date "1858.??.??"]
[Round "?"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]
[WhiteElo "?"]
[BlackElo "?"]
[TimeControl "-"]
[ECO "C41"]
[Opening "Philidor Defense"]
[Termination "Normal"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6
7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7
12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+
Nxb8 17. Rd8# 1-0`
});

const state = {
  Chess: null,
  engine: null,
  engineReady: false,
  stockfish: null,
  stockfishReady: false,
  stockfishInitPromise: null,
  stockfishInitStartedAt: 0,
  gameData: null,
  gameSource: 'demo',
  pgn: '',
  headers: {},
  moves: [],
  positions: [],
  analyses: [],
  gradedMoves: [],
  currentIndex: 0,
  orientation: 'white',
  reviewedColor: 'w',
  reviewedUsername: '',
  lookupUsername: '',
  lookupGames: [],
  highlightPlies: [],
  highlightPlySet: new Set(),
  guidedHintShown: false,
  lesson: null,
  lessonGeminiLoaded: false,
  lessonLoading: false,
  lessonAbort: null,
  lessonAutoShown: false,
  lessonAutoTimer: null,
  analysisToken: 0,
  analysisDone: false,
  analysisEngine: 'local',
  reviewBusy: false,
  playing: false,
  playbackMode: null,
  playbackRunId: 0,
  highlightScheduleId: 0,
  playTimer: null,
  highlightTimer: null,
  playDirection: 1,
  lookupBusy: false,
  lookupToken: 0,
  lookupAbort: null,
  geminiToken: 0,
  geminiTimer: null,
  geminiAbort: null,
  geminiCooldownUntil: 0,
  geminiDisabledUntil: 0,
  voiceEnabled: true,
  selectedKokoroVoice: DEFAULT_KOKORO_VOICE,
  speakingToken: 0,
  voiceDebounceTimer: null,
  currentSpeech: '',
  currentCoachText: '',
  isSpeaking: false,
  kokoroWorker: null,
  kokoroWorkerUrl: '',
  kokoroReady: false,
  kokoroLoading: false,
  kokoroLoadPromise: null,
  kokoroLoadResolve: null,
  kokoroLoadReject: null,
  kokoroLoadTimer: null,
  kokoroProgress: 0,
  kokoroLastFile: '',
  kokoroError: null,
  kokoroRetryAfter: 0,
  kokoroRequestCounter: 0,
  kokoroActiveRequest: null,
  kokoroQueue: [],
  kokoroBusy: false,
  kokoroAudioCache: new Map(),
  kokoroPrefetches: new Map(),
  kokoroPrefetchTimer: null,
  kokoroPrefetchEpoch: 0,
  provisionalPrefetchStarted: false,
  kokoroPlayback: null,
  kokoroDbPromise: null,
  kokoroGenerating: false,
  kokoroGenerationToken: 0,
  voiceAudioContext: null,
  voiceUnlockInstalled: false,
  positionInfo: [],
  boardResizeObserver: null,
  lastFocusedBeforeReview: null,
  fatal: false
};

const ui = {};

function cacheElements() {
  const ids = [
    'brandHome', 'enginePill', 'engineStatus', 'newGameBtn',
    'landingView', 'lookupForm', 'usernameInput', 'lookupBtn', 'lookupBtnLabel',
    'lookupError', 'demoBtn', 'demoBtnEmpty', 'libraryPanel', 'libraryStatus',
    'libraryUser', 'gamesList', 'libraryFooter', 'libraryFooterText',
    'reviewView', 'backToGames', 'reviewTitle', 'reviewResult', 'reviewSubtitle',
    'reviewedAs', 'gameLink', 'copyPgnBtn',
    'evalTrack', 'evalWhite', 'evalTag', 'evalReadout',
    'topPlayer', 'bottomPlayer', 'boardFrame', 'board', 'arrowOverlay',
    'boardOverlay', 'boardOverlayTitle', 'boardOverlayText',
    'analysisProgressBar', 'analysisProgressLabel',
    'currentPly', 'totalPly', 'navFirst', 'navPrev', 'navPlay', 'navNext',
    'navLast', 'flipBtn', 'highlightCounter', 'highlightCount',
    'coachCard', 'coachStatus', 'coachSource', 'coachBadge', 'coachEyebrow',
    'coachTitle', 'coachSubtitle', 'coachText', 'coachLoading',
    'voiceToggle', 'voiceLabel', 'voiceSelect', 'speakBtn',
    'reviewSummary', 'accuracyRing', 'accuracyValue', 'performanceTitle',
    'performanceNote', 'gradeBreakdown', 'lessonBtn',
    'movePanel', 'moveListBody', 'moveListLoading', 'moveListEmpty',
    'legendToggle', 'classificationLegend', 'legendItems',
    'lessonDialog', 'lessonClose', 'lessonTitle', 'lessonSummary',
    'lessonFocus', 'lessonChecklist', 'lessonMomentsWrap', 'lessonMomentCount',
    'lessonMoments', 'lessonReviewBtn', 'lessonDismissBtn', 'lessonSource',
    'toastRegion'
  ];

  for (const id of ids) {
    ui[id] = document.getElementById(id);
  }
}

/* ============================================================================
   Small shared helpers
   ========================================================================== */

function byId(id) {
  return document.getElementById(id);
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function yieldToBrowser() {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function readStorage(key, fallback = '') {
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* Private browsing or a full storage bucket: preferences degrade gracefully. */
  }
}

function removeStorage(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* Ignore storage failures. */
  }
}

function readJSONStorage(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    if (!value) return fallback;
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function writeJSONStorage(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Ignore storage failures. */
  }
}

function formatDate(timestamp) {
  if (!timestamp) return 'Classic game';
  const date = new Date(timestamp * 1000);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const gameDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayDiff = Math.round((today - gameDay) / 86400000);

  if (dayDiff === 0) return 'Today';
  if (dayDiff === 1) return 'Yesterday';

  const options = { month: 'short', day: 'numeric' };
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function formatTimeControl(game) {
  const timeClass = game?.time_class
    ? game.time_class.charAt(0).toUpperCase() + game.time_class.slice(1)
    : 'Chess';
  const raw = String(game?.time_control || '').trim();

  if (!raw || raw === '-') return timeClass;
  if (raw.includes('/')) return `${timeClass} · Daily`;

  const [base, increment] = raw.split('+');
  const seconds = Number(base);
  if (!Number.isFinite(seconds) || seconds <= 0) return timeClass;

  if (Number(increment) > 0) {
    const minutes = Math.round(seconds / 60);
    return `${timeClass} · ${minutes}+${increment}`;
  }

  if (seconds < 60) return `${timeClass} · ${seconds}s`;
  const minutes = seconds / 60;
  const readable = Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1);
  return `${timeClass} · ${readable} min`;
}

function formatPlayerName(name) {
  return String(name || 'Unknown player').trim() || 'Unknown player';
}

function initialsFor(name) {
  const clean = formatPlayerName(name).replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function classificationBadge(grade, extraClass = '') {
  const cls = typeof grade === 'string' ? CLASSIFICATIONS[grade] : grade;
  if (!cls) return '';
  return `<span class="grade-badge grade-${cls.id} ${extraClass}" aria-hidden="true">${escapeHTML(cls.mark)}</span>`;
}

function showToast(message, type = 'info', duration = 3400) {
  if (!ui.toastRegion) return;
  const toast = document.createElement('div');
  toast.className = `toast${type === 'error' ? ' is-error' : type === 'info' ? ' is-info' : ''}`;
  toast.textContent = message;
  ui.toastRegion.appendChild(toast);

  window.setTimeout(() => {
    toast.classList.add('is-leaving');
    window.setTimeout(() => toast.remove(), 240);
  }, duration);
}

function setEngineState(kind, text) {
  if (!ui.enginePill || !ui.engineStatus) return;
  ui.enginePill.classList.toggle('is-busy', kind === 'busy');
  ui.enginePill.classList.toggle('is-error', kind === 'error');
  ui.engineStatus.textContent = text;
}

function refreshEngineLabel() {
  if (!state.engineReady) {
    setEngineState('error', 'Engine offline');
    return;
  }
  if (state.stockfishReady) {
    setEngineState('ready', 'Stockfish 16');
    if (ui.enginePill) ui.enginePill.title = 'Stockfish 16 analysis engine ready';
  } else {
    setEngineState('ready', 'Local engine');
    if (ui.enginePill) ui.enginePill.title = 'Local heuristic engine active. Stockfish is not available.';
  }
}

function setLookupError(message) {
  if (!ui.lookupError) return;
  if (!message) {
    ui.lookupError.hidden = true;
    ui.lookupError.textContent = '';
    return;
  }
  ui.lookupError.textContent = message;
  ui.lookupError.hidden = false;
}

function setLookupBusy(busy) {
  state.lookupBusy = busy;
  if (!ui.lookupBtn) return;
  ui.lookupBtn.disabled = busy;
  ui.lookupBtn.classList.toggle('is-loading', busy);
  ui.lookupBtnLabel.textContent = busy ? 'Finding games…' : 'Review games';
  ui.usernameInput?.setAttribute('aria-busy', busy ? 'true' : 'false');
}

function setAnalysisBusy(busy) {
  state.reviewBusy = busy;
  const controls = [ui.navFirst, ui.navPrev, ui.navPlay, ui.navNext, ui.navLast, ui.flipBtn];
  for (const button of controls) {
    if (button) button.disabled = busy;
  }
  if (busy) stopPlayback();
}

function populateLegend() {
  if (!ui.legendItems) return;
  ui.legendItems.innerHTML = GRADE_ORDER.map((key) => {
    const cls = CLASSIFICATIONS[key];
    return `<span class="legend-item">${classificationBadge(cls)}<span>${escapeHTML(cls.label)}</span></span>`;
  }).join('');
}

/* ============================================================================
   Boot and event wiring
   ========================================================================== */

async function init() {
  cacheElements();
  populateLegend();
  restorePreferences();
  bindEvents();
  setupBoardSizing();
  initVoice();
  buildMoveListSkeleton();
  setEngineState('busy', 'Warming up engine');

  try {
    state.Chess = await loadChessLibrary();
    state.engine = new ReviewEngine(state.Chess);
    state.engineReady = true;
    setEngineState('busy', 'Loading Stockfish');
    if (ui.enginePill) ui.enginePill.title = 'Loading the Stockfish 16 analysis engine';
    ui.lookupBtn.disabled = false;
    ui.demoBtn.disabled = false;
    ui.demoBtnEmpty.disabled = false;
    state.stockfishInitStartedAt = Date.now();
    state.stockfishInitPromise = initialiseStockfish();
  } catch (error) {
    console.error('Chess library failed to load:', error);
    state.fatal = true;
    setEngineState('error', 'Engine offline');
    setLookupError('The chess engine library could not be loaded. Please check your internet connection and reload the page. If you opened index.html directly, run start.bat first.');
    ui.lookupBtn.disabled = true;
    ui.usernameInput.disabled = true;
    ui.demoBtn.disabled = true;
    ui.demoBtnEmpty.disabled = true;
    showToast('Chess library failed to load. Check your connection and reload.', 'error', 7000);
  }
}

async function loadChessLibrary() {
  let lastError = null;
  for (const url of CHESS_MODULE_URLS) {
    try {
      const module = await import(url);
      if (module?.Chess) return module.Chess;
    } catch (error) {
      lastError = error;
      console.warn(`Could not load chess.js from ${url}`, error);
    }
  }
  throw lastError || new Error('All chess.js CDN sources failed.');
}

function restorePreferences() {
  const savedVoice = readStorage(VOICE_ENABLED_KEY, 'true');
  state.voiceEnabled = savedVoice !== 'false';

  const storedKokoroVoice = readStorage(KOKORO_VOICE_KEY, DEFAULT_KOKORO_VOICE);
  state.selectedKokoroVoice = KOKORO_VOICES.some((voice) => voice.id === storedKokoroVoice)
    ? storedKokoroVoice
    : DEFAULT_KOKORO_VOICE;
  writeStorage(KOKORO_VOICE_KEY, state.selectedKokoroVoice);

  const lastUsername = readStorage(LAST_USERNAME_KEY, '').trim();
  if (lastUsername && ui.usernameInput) {
    ui.usernameInput.value = lastUsername;
  }

  updateVoiceToggleUI();
}

function bindEvents() {
  ui.lookupForm?.addEventListener('submit', handleLookupSubmit);
  ui.usernameInput?.addEventListener('input', () => {
    if (!ui.lookupError.hidden) setLookupError('');
  });
  ui.demoBtn?.addEventListener('click', loadDemoGame);
  ui.demoBtnEmpty?.addEventListener('click', loadDemoGame);
  ui.brandHome?.addEventListener('click', (event) => {
    event.preventDefault();
    returnToLanding(true);
  });
  ui.backToGames?.addEventListener('click', () => returnToLanding(true));
  ui.newGameBtn?.addEventListener('click', () => returnToLanding(true));
  ui.gamesList?.addEventListener('click', handleGameCardClick);

  ui.navFirst?.addEventListener('click', () => goToPly(0, { fromUser: true }));
  ui.navPrev?.addEventListener('click', () => goToPly(state.currentIndex - 1, { fromUser: true }));
  ui.navNext?.addEventListener('click', () => goToPly(state.currentIndex + 1, { fromUser: true }));
  ui.navLast?.addEventListener('click', () => goToPly(state.moves.length, { fromUser: true }));
  ui.navPlay?.addEventListener('click', togglePlayback);
  ui.flipBtn?.addEventListener('click', flipBoard);

  ui.lessonBtn?.addEventListener('click', () => openGameLesson());
  ui.lessonClose?.addEventListener('click', closeGameLesson);
  ui.lessonDismissBtn?.addEventListener('click', closeGameLesson);
  ui.lessonDialog?.addEventListener('close', handleLessonDialogClose);
  ui.lessonDialog?.addEventListener('click', (event) => {
    if (event.target === ui.lessonDialog) closeGameLesson();
  });
  ui.lessonReviewBtn?.addEventListener('click', reviewFirstLessonMoment);
  ui.lessonMoments?.addEventListener('click', handleLessonMomentClick);

  ui.moveListBody?.addEventListener('click', handleMoveListClick);
  ui.legendToggle?.addEventListener('click', toggleLegend);
  ui.copyPgnBtn?.addEventListener('click', copyPgn);

  ui.voiceToggle?.addEventListener('click', toggleVoice);
  ui.voiceSelect?.addEventListener('change', handleVoiceChange);
  ui.speakBtn?.addEventListener('click', speakCurrentCoach);

  document.addEventListener('keydown', handleGlobalKeydown);
  window.addEventListener('beforeunload', cleanupBeforeUnload);
  window.addEventListener('resize', () => updatePieceSize(), { passive: true });
}

function setupBoardSizing() {
  if (!ui.boardFrame) return;
  if ('ResizeObserver' in window) {
    state.boardResizeObserver = new ResizeObserver(() => updatePieceSize());
    state.boardResizeObserver.observe(ui.boardFrame);
  }
  updatePieceSize();
}

function updatePieceSize() {
  if (!ui.boardFrame) return;
  const width = ui.boardFrame.clientWidth;
  if (!width) return;
  const square = width / 8;
  document.documentElement.style.setProperty('--piece-size', `${(square * 0.8).toFixed(2)}px`);
}

function cleanupBeforeUnload() {
  if (state.lookupAbort) state.lookupAbort.abort();
  if (state.geminiAbort) state.geminiAbort.abort();
  if (state.lessonAbort) state.lessonAbort.abort();
  cancelKokoroPrefetches();
  stopVoiceAudioPlayback();
  if (state.kokoroWorker) state.kokoroWorker.terminate();
  if (state.kokoroWorkerUrl) URL.revokeObjectURL(state.kokoroWorkerUrl);
  if (state.stockfish) state.stockfish.terminate();
  clearTimeout(state.playTimer);
  clearTimeout(state.highlightTimer);
  clearTimeout(state.lessonAutoTimer);
}

/* ============================================================================
   2. Chess.com public API and recent-game library
   ========================================================================== */

async function handleLookupSubmit(event) {
  event.preventDefault();
  if (state.fatal || state.lookupBusy) return;
  if (!state.engineReady) {
    setLookupError('The analysis engine is still loading. Please try again in a moment.');
    return;
  }

  const username = ui.usernameInput.value.trim().replace(/^@+/, '');
  setLookupError('');

  if (!username) {
    setLookupError('Enter a Chess.com username to get started.');
    ui.usernameInput.focus();
    return;
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(username)) {
    setLookupError('That doesn’t look like a Chess.com username. Use letters, numbers, hyphens or underscores.');
    ui.usernameInput.focus();
    return;
  }

  await loadRecentGames(username);
}

async function loadRecentGames(username) {
  if (!state.engineReady) {
    setLookupError('The analysis engine is still loading. Please try again in a moment.');
    return;
  }

  setLookupError('');
  setLookupBusy(true);
  renderLibraryLoading(username);
  state.lookupToken += 1;
  const token = state.lookupToken;

  if (state.lookupAbort) state.lookupAbort.abort();
  state.lookupAbort = new AbortController();
  const signal = state.lookupAbort.signal;

  try {
    const result = await fetchRecentGames(username, signal);
    if (token !== state.lookupToken) return;

    state.lookupUsername = result.username;
    state.lookupGames = result.games;
    state.lookupGamesMeta = {
      archivesFetched: result.archivesFetched,
      monthLabel: result.monthLabel,
      standardGamesSeen: result.standardGamesSeen
    };

    writeStorage(LAST_USERNAME_KEY, result.username);
    ui.libraryUser.textContent = `@${result.username}`;
    ui.libraryUser.hidden = false;

    if (!result.games.length) {
      renderLibraryEmpty({
        title: 'No standard games found',
        message: `No recent standard chess games were found for @${result.username}. Play a game on Chess.com, then try again.`,
        showRetry: true,
        retryUsername: result.username
      });
      ui.libraryFooter.hidden = true;
      return;
    }

    renderGameLibrary(result.games, result.username, result);
  } catch (error) {
    if (error?.name === 'AbortError' || signal.aborted) return;
    if (token !== state.lookupToken) return;
    console.error('Recent game lookup failed:', error);

    const message = friendlyChessComError(error, username);
    setLookupError(message);
    renderLibraryEmpty({
      title: error?.kind === 'not-found' ? 'Player not found' : error?.kind === 'rate-limit' ? 'A little too fast' : 'Couldn’t load games',
      message,
      showRetry: true,
      isError: true,
      retryUsername: username
    });
  } finally {
    if (token === state.lookupToken) {
      setLookupBusy(false);
      if (state.engineReady) refreshEngineLabel();
    }
  }
}

async function fetchRecentGames(username, signal) {
  const encoded = encodeURIComponent(username);
  setEngineState('busy', 'Finding games');

  let archives;
  try {
    archives = await fetchJSON(`${CHESS_COM_API}/player/${encoded}/games/archives`, { signal });
  } catch (error) {
    if (error?.status === 404) {
      const notFound = new Error(`No Chess.com player named @${username} was found.`);
      notFound.kind = 'not-found';
      notFound.status = 404;
      throw notFound;
    }
    throw error;
  }

  const archiveUrls = Array.isArray(archives?.archives) ? archives.archives.slice() : [];
  if (!archiveUrls.length) {
    return {
      username,
      games: [],
      archivesFetched: 0,
      standardGamesSeen: 0,
      monthLabel: ''
    };
  }

  const ordered = archiveUrls.slice().reverse();
  const collected = [];
  let archivesFetched = 0;
  let standardGamesSeen = 0;
  let monthLabel = '';

  for (let index = 0; index < Math.min(3, ordered.length); index += 1) {
    const archiveUrl = ordered[index];
    const archive = await fetchJSON(archiveUrl, { signal });
    archivesFetched += 1;
    monthLabel = formatArchiveMonth(archiveUrl);
    const games = Array.isArray(archive?.games) ? archive.games : [];
    const standard = games.filter((game) => isStandardChessGame(game));
    standardGamesSeen += standard.length;
    collected.push(...standard);

    if (collected.length >= 12) break;
  }

  const seen = new Set();
  const uniqueGames = collected
    .filter((game) => {
      const identity = game.uuid || game.url || `${game.end_time}-${game.white?.username}-${game.black?.username}`;
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    })
    .sort((a, b) => Number(b.end_time || 0) - Number(a.end_time || 0))
    .slice(0, MAX_RECENT_GAMES);

  if (!uniqueGames.length) {
    return {
      username,
      games: [],
      archivesFetched,
      standardGamesSeen,
      monthLabel
    };
  }

  return {
    username,
    games: uniqueGames,
    archivesFetched,
    standardGamesSeen,
    monthLabel
  };
}

function isStandardChessGame(game) {
  if (!game || !game.pgn) return false;
  if (game.rules && game.rules !== 'chess') return false;
  if (game.initial_setup && game.initial_setup !== START_FEN) return false;
  return true;
}

function formatArchiveMonth(url) {
  const match = String(url).match(/\/(\d{4})\/(\d{2})$/);
  if (!match) return '';
  const date = new Date(Number(match[1]), Number(match[2]) - 1, 1);
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(date);
}

async function fetchJSON(url, options = {}) {
  const { signal, ...rest } = options;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 18000);
  let onAbort = null;

  if (signal) {
    if (signal.aborted) controller.abort();
    onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const response = await fetch(url, {
      ...rest,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(rest.headers || {})
      }
    });

    if (!response.ok) {
      const error = new Error(`Request failed with HTTP ${response.status}`);
      error.status = response.status;
      error.kind = response.status === 429 ? 'rate-limit' : response.status === 404 ? 'not-found' : 'http';
      throw error;
    }

    return await response.json();
  } catch (error) {
    if (error?.name === 'AbortError' && signal?.aborted) {
      const abortError = new DOMException('Request cancelled', 'AbortError');
      abortError.name = 'AbortError';
      throw abortError;
    }
    if (error?.name === 'AbortError') {
      const timeoutError = new Error('The request timed out.');
      timeoutError.kind = 'timeout';
      throw timeoutError;
    }
    if (error?.kind) throw error;
    const networkError = new Error('Network request failed.');
    networkError.kind = 'network';
    networkError.cause = error;
    throw networkError;
  } finally {
    window.clearTimeout(timeout);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function friendlyChessComError(error, username) {
  if (error?.kind === 'not-found' || error?.status === 404) {
    return `No Chess.com player named @${username} was found. Check the spelling and try again.`;
  }
  if (error?.kind === 'rate-limit' || error?.status === 429) {
    return 'Chess.com is rate limiting requests right now. Wait a minute, then try your lookup again.';
  }
  if (error?.kind === 'timeout') {
    return 'Chess.com took too long to answer. Check your connection and try again.';
  }
  if (error?.kind === 'network') {
    return 'Couldn’t reach Chess.com. Check your internet connection, then try again.';
  }
  return 'Something went wrong while loading those games. Please try again in a moment.';
}

function renderLibraryLoading(username) {
  if (!ui.libraryStatus || !ui.gamesList) return;
  ui.libraryStatus.hidden = true;
  ui.libraryFooter.hidden = true;
  ui.libraryUser.hidden = false;
  ui.libraryUser.textContent = `@${username}`;
  ui.gamesList.hidden = false;
  ui.gamesList.innerHTML = `
    <div class="game-list-loading" aria-label="Loading recent games" aria-busy="true">
      <span class="skeleton-card"></span>
      <span class="skeleton-card"></span>
      <span class="skeleton-card"></span>
      <span class="skeleton-card"></span>
    </div>
  `;
}

function renderGameLibrary(games, username, meta) {
  if (!ui.gamesList || !ui.libraryStatus) return;
  ui.libraryStatus.hidden = true;
  ui.libraryFooter.hidden = false;
  ui.gamesList.hidden = false;

  ui.gamesList.innerHTML = games.map((game, index) => {
    const white = game.white || {};
    const black = game.black || {};
    const lower = username.toLowerCase();
    const reviewedIsWhite = String(white.username || '').toLowerCase() === lower;
    const outcome = outcomeForPlayer(game, username);
    const result = parsePgnHeaders(game.pgn || '').Result || '';
    const whiteClass = String(white.username || '').toLowerCase() === lower ? ' is-you' : '';
    const blackClass = String(black.username || '').toLowerCase() === lower ? ' is-you' : '';
    const whiteScore = scoreForResult(white.result);
    const blackScore = scoreForResult(black.result);
    const timeClass = game.time_class ? game.time_class.charAt(0).toUpperCase() + game.time_class.slice(1) : 'Chess';

    return `
      <div class="game-card-wrap" role="listitem" style="animation-delay:${Math.min(index * 28, 240)}ms">
        <button class="game-card" type="button" data-game-index="${index}" aria-label="Review ${escapeHTML(white.username || 'White')} versus ${escapeHTML(black.username || 'Black')}, ${escapeHTML(outcome.label)}">
          <span class="game-card-top">
            <span class="outcome-badge outcome-${outcome.kind}">${escapeHTML(outcome.label)}</span>
            <span class="time-chip">${escapeHTML(timeClass)}</span>
            <span class="game-date">${escapeHTML(formatDate(game.end_time))}</span>
          </span>
          <span class="game-matchups">
            <span class="matchup${whiteClass}">
              <span class="color-swatch white" aria-label="White"></span>
              <span class="matchup-name">${escapeHTML(formatPlayerName(white.username))}</span>
              <span class="matchup-rating">${white.rating ? `(${escapeHTML(white.rating)})` : ''}</span>
              <span class="matchup-score">${escapeHTML(whiteScore)}</span>
            </span>
            <span class="matchup${blackClass}">
              <span class="color-swatch black" aria-label="Black"></span>
              <span class="matchup-name">${escapeHTML(formatPlayerName(black.username))}</span>
              <span class="matchup-rating">${black.rating ? `(${escapeHTML(black.rating)})` : ''}</span>
              <span class="matchup-score">${escapeHTML(blackScore)}</span>
            </span>
          </span>
          <span class="game-card-foot">
            <span>${escapeHTML(formatTimeControl(game))}${result ? ` · ${escapeHTML(result)}` : ''}</span>
            <span class="review-cta">Review game <span aria-hidden="true">→</span></span>
          </span>
        </button>
      </div>
    `;
  }).join('');

  const total = games.length;
  const archiveCopy = meta?.archivesFetched > 1 ? 'across recent months' : 'from the latest archive';
  ui.libraryFooterText.textContent = `${total} recent standard game${total === 1 ? '' : 's'} ${archiveCopy}.`;

  if (window.matchMedia('(max-width: 960px)').matches) {
    window.setTimeout(() => {
      ui.libraryPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  }
}

function renderLibraryEmpty({ title, message, showRetry = false, isError = false, retryUsername = '' }) {
  if (!ui.libraryStatus || !ui.gamesList) return;
  ui.gamesList.hidden = true;
  ui.libraryFooter.hidden = true;
  ui.libraryStatus.hidden = false;
  ui.libraryStatus.className = `library-empty${isError ? ' is-error' : ''}`;

  const currentUsername = retryUsername || state.lookupUsername || ui.usernameInput.value.trim().replace(/^@+/, '');
  const escapedRetryUsername = currentUsername ? escapeHTML(currentUsername) : '';
  ui.libraryStatus.innerHTML = `
    <div class="empty-board-wrap" aria-hidden="true">
      <div class="empty-board"></div>
      <span class="empty-knight">${isError ? '!' : '♞'}</span>
      <span class="empty-spark">✦</span>
    </div>
    <h3>${escapeHTML(title)}</h3>
    <p>${escapeHTML(message)}</p>
    ${showRetry ? `<button class="btn btn-secondary btn-sm" id="libraryRetryBtn" type="button" data-retry-username="${escapedRetryUsername}">Try again</button>` : ''}
    <button class="btn btn-secondary btn-sm" id="libraryDemoBtn" type="button">Review a sample game</button>
  `;

  const retry = byId('libraryRetryBtn');
  const demo = byId('libraryDemoBtn');
  retry?.addEventListener('click', () => {
    if (ui.usernameInput && retry.dataset.retryUsername) {
      ui.usernameInput.value = retry.dataset.retryUsername;
      ui.lookupForm.requestSubmit();
    }
  });
  demo?.addEventListener('click', loadDemoGame);
}

function outcomeForPlayer(game, username) {
  const lower = username.toLowerCase();
  const white = game.white || {};
  const black = game.black || {};
  const player = String(white.username || '').toLowerCase() === lower ? white : black;
  const raw = String(player.result || '').toLowerCase();

  if (raw === 'win') return { kind: 'win', label: 'Win' };
  if (['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'].includes(raw)) {
    return { kind: 'draw', label: 'Draw' };
  }
  return { kind: 'loss', label: 'Loss' };
}

function scoreForResult(result) {
  const raw = String(result || '').toLowerCase();
  if (raw === 'win') return '1';
  if (['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'].includes(raw)) return '½';
  if (!raw) return '';
  return '0';
}

function handleGameCardClick(event) {
  const button = event.target.closest('[data-game-index]');
  if (!button) return;
  const index = Number(button.dataset.gameIndex);
  const game = state.lookupGames[index];
  if (!game) return;

  if (!state.engineReady) {
    showToast('The analysis engine is still loading.', 'error');
    return;
  }

  loadGameFromChessCom(game);
}

function loadGameFromChessCom(game) {
  const white = game.white || {};
  const black = game.black || {};
  const lower = state.lookupUsername.toLowerCase();
  const reviewedColor = String(white.username || '').toLowerCase() === lower ? 'w' : 'b';

  state.gameSource = 'chesscom';
  state.reviewedUsername = state.lookupUsername;
  openReview({
    gameData: game,
    pgn: game.pgn,
    reviewedColor,
    reviewedUsername: state.lookupUsername,
    source: 'chesscom'
  });
}

function loadDemoGame() {
  if (!state.engineReady) {
    showToast('The analysis engine is still loading. Please try again in a moment.', 'error');
    return;
  }
  state.gameSource = 'demo';
  state.reviewedUsername = 'Paul Morphy';
  openReview({
    gameData: DEMO_GAME,
    pgn: DEMO_GAME.pgn,
    reviewedColor: 'w',
    reviewedUsername: 'Paul Morphy',
    source: 'demo'
  });
}

/* ============================================================================
   3. PGN parsing, position reconstruction and chess helpers
   ========================================================================== */

function buildOpeningBook(lines) {
  const root = Object.create(null);
  for (const line of lines) {
    const sans = line.trim().split(/\s+/).filter(Boolean);
    let node = root;
    for (const san of sans) {
      if (!node[san]) node[san] = Object.create(null);
      node = node[san];
    }
  }
  return root;
}

function isBookMove(historySans, moveSan) {
  if (historySans.length >= BOOK_MAX_PLIES) return false;
  let node = OPENING_BOOK;
  for (const san of historySans) {
    node = node[san];
    if (!node) return false;
  }
  return Boolean(node[moveSan]);
}

function parsePgnHeaders(pgn) {
  const headers = Object.create(null);
  if (!pgn) return headers;
  const regex = /^\s*\[([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm;
  let match;
  while ((match = regex.exec(pgn)) !== null) {
    headers[match[1]] = match[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return headers;
}

function parseGameToPositions(ChessClass, pgn) {
  const headers = parsePgnHeaders(pgn);
  if (!pgn || !pgn.trim()) throw new Error('This game does not include a PGN movelist.');

  const loader = new ChessClass();
  try {
    loader.loadPgn(pgn, { strict: false });
  } catch (error) {
    throw new Error(`The game’s PGN could not be parsed: ${error?.message || 'invalid notation'}`);
  }

  const history = loader.history({ verbose: true });
  if (!history.length) throw new Error('No playable moves were found in this game.');

  const initialFen = headers.FEN || history[0].before || START_FEN;
  const moves = [];
  const positions = [initialFen];
  const replay = new ChessClass();

  try {
    replay.load(initialFen);
  } catch {
    throw new Error('The game starts from a position that could not be loaded.');
  }

  for (const recordedMove of history) {
    let played;
    try {
      played = replay.move(recordedMove.san, { strict: false });
    } catch (error) {
      throw new Error(`The move ${recordedMove.san} could not be replayed: ${error?.message || 'illegal move'}`);
    }
    moves.push({
      ...played,
      san: played.san,
      lan: played.lan || `${played.from}${played.to}${played.promotion || ''}`,
      moveNumber: parseMoveNumber(played.before)
    });
    positions.push(replay.fen());
  }

  return {
    headers,
    moves,
    positions,
    initialFen,
    finalFen: replay.fen()
  };
}

function buildPositionInfo(ChessClass, positions) {
  return positions.map((fen) => {
    try {
      const game = new ChessClass(fen);
      const board = game.board();
      let kingSquare = null;
      const turn = game.turn();
      for (let row = 0; row < 8; row += 1) {
        for (let file = 0; file < 8; file += 1) {
          const piece = board[row][file];
          if (piece && piece.type === 'k' && piece.color === turn) {
            kingSquare = `${FILES[file]}${8 - row}`;
            break;
          }
        }
        if (kingSquare) break;
      }
      return {
        fen,
        turn,
        board,
        inCheck: game.inCheck(),
        checkmate: game.isCheckmate(),
        stalemate: game.isStalemate(),
        draw: game.isDraw(),
        kingSquare
      };
    } catch {
      return {
        fen,
        turn: fen.split(' ')[1] || 'w',
        board: Array.from({ length: 8 }, () => Array(8).fill(null)),
        inCheck: false,
        checkmate: false,
        stalemate: false,
        draw: false,
        kingSquare: null
      };
    }
  });
}

function parseMoveNumber(fen) {
  const parts = String(fen || '').split(' ');
  const number = Number(parts[5]);
  return Number.isFinite(number) && number > 0 ? number : 1;
}

function sideToMoveFromFen(fen) {
  return String(fen || '').split(' ')[1] === 'b' ? 'b' : 'w';
}

function positionToWhiteScore(score, turn) {
  return turn === 'b' ? -score : score;
}

function whiteScoreForPly(index) {
  const analysis = state.analyses[index];
  if (!analysis) return 0;
  const turn = state.positionInfo?.[index]?.turn || sideToMoveFromFen(state.positions[index]);
  return positionToWhiteScore(analysis.score, turn);
}

function evaluatePositionQuick(fen, ChessClass) {
  try {
    const game = new ChessClass(fen);
    if (game.isCheckmate()) return -MATE_SCORE;
    if (game.isDraw()) return 0;
    const engine = new ReviewEngine(ChessClass, { quick: true });
    return engine.evaluateForTurn(game);
  } catch {
    return 0;
  }
}

function isMateScore(score) {
  return Math.abs(Number(score) || 0) >= MATE_SCORE - 1000;
}

function winProbability(scoreCp) {
  if (isMateScore(scoreCp)) return scoreCp > 0 ? 1 : 0;
  const cp = clamp(Number(scoreCp) || 0, -1500, 1500);
  return 1 / (1 + Math.exp(-0.00368208 * cp));
}

function winPercent(scoreCp) {
  return winProbability(scoreCp) * 100;
}

function formatEval(scoreCp, scoreTurn) {
  const tag = `${scoreTurn}-${scoreCp}`;
  const whiteScore = positionToWhiteScore(scoreCp, scoreTurn);
  const mate = isMateScore(whiteScore);
  let text;
  let spoken;

  if (mate) {
    const leader = whiteScore > 0 ? 'White' : 'Black';
    text = `${whiteScore > 0 ? '+' : '−'}M`;
    spoken = `${leader} has a forced mate.`;
  } else {
    const pawns = clamp(whiteScore / 100, -99, 99);
    text = `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
    if (pawns === 0) {
      spoken = 'The position is equal.';
    } else {
      spoken = `${pawns > 0 ? 'White' : 'Black'} is ahead by ${Math.abs(pawns).toFixed(1)} pawns.`;
    }
  }

  return {
    key: tag,
    whiteScore,
    text,
    spoken,
    isMate: mate,
    isPositive: whiteScore > 0,
    isNegative: whiteScore < 0
  };
}

function evalBarPercent(whiteScore) {
  if (isMateScore(whiteScore)) return whiteScore > 0 ? 98.5 : 1.5;
  const percent = winProbability(whiteScore) * 100;
  return clamp(percent, 1.5, 98.5);
}

function formatEvalForPrompt(scoreCp, scoreTurn) {
  const whiteScore = positionToWhiteScore(scoreCp, scoreTurn);
  if (isMateScore(whiteScore)) return whiteScore > 0 ? 'White has a forced mate' : 'Black has a forced mate';
  const value = (whiteScore / 100).toFixed(2);
  return `${whiteScore >= 0 ? '+' : ''}${value} pawns (White's point of view)`;
}

function materialAdvantage(board) {
  let white = 0;
  let black = 0;
  for (const row of board) {
    for (const piece of row) {
      if (!piece || piece.type === 'k') continue;
      if (piece.color === 'w') white += PIECE_VALUES[piece.type];
      else black += PIECE_VALUES[piece.type];
    }
  }
  return Math.round((white - black) / 100);
}

function pieceDescription(piece) {
  return PIECE_NAMES[piece] || 'piece';
}

function squareFile(square) {
  return square ? square.charCodeAt(0) - 97 : -1;
}

function squareRank(square) {
  return square ? Number(square[1]) - 1 : -1;
}

function sanToSpeech(san) {
  if (!san) return 'that move';
  let text = String(san)
    .replace(/^O-O-O$/, 'castles queenside')
    .replace(/^O-O$/, 'castles kingside')
    .replace(/^([KQRBN])/, (_, piece) => ({ K: 'king ', Q: 'queen ', R: 'rook ', B: 'bishop ', N: 'knight ' }[piece]))
    .replace(/x/g, ' takes ')
    .replace(/=([QRBN])/g, (_, piece) => ` promotes to ${pieceDescription(piece.toLowerCase())}`)
    .replace(/\+/g, ' with check')
    .replace(/#/g, ' checkmate')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(/([a-h])([1-8])/g, '$1 $2');
  return text;
}

function moveQualityWord(grade) {
  if (!grade) return 'reviewed';
  if (['best', 'brilliant', 'great', 'excellent'].includes(grade.id)) return 'strong';
  if (['good', 'book'].includes(grade.id)) return 'reasonable';
  return 'imprecise';
}

/* ============================================================================
   4. Stockfish 16 worker + local fallback engine
   ----------------------------------------------------------------------------
   Stockfish.js 16 is loaded as an external Web Worker (GPLv3, stockfish.js by
   Chess.com / nmrugg). The worker is created from a local Blob so it can use a
   CORS-enabled CDN script, and it uses a URL hash to locate its .wasm binary.
   If the worker cannot load, ReviewEngine below keeps the app fully usable with
   a fast local heuristic analysis.
   ========================================================================== */

class StockfishClient {
  constructor() {
    this.worker = null;
    this.ready = false;
    this.phase = 'idle';
    this.currentTask = null;
    this.queue = [];
    this.lines = new Map();
    this.maxDepth = 0;
    this.blobUrl = '';
    this.bootTimer = null;
    this.discardTimer = null;
    this.discarding = false;
    this.onFatalError = null;
  }

  async init(timeoutMs = 14000) {
    let lastError = null;
    for (const source of STOCKFISH_SOURCES) {
      try {
        await this.boot(source, timeoutMs);
        return true;
      } catch (error) {
        lastError = error;
        console.warn('Stockfish source unavailable:', source.js, error);
        this.shutdownWorker();
      }
    }
    throw lastError || new Error('Stockfish could not be started.');
  }

  boot(source, timeoutMs) {
    return new Promise((resolve, reject) => {
      this.shutdownWorker();
      this.phase = 'boot';
      this.ready = false;

      this.bootTimer = window.setTimeout(() => {
        this.failBoot(new Error('Stockfish took too long to start.'));
      }, timeoutMs);

      const bootResolve = () => {
        window.clearTimeout(this.bootTimer);
        this.bootTimer = null;
        this.bootResolve = null;
        this.bootReject = null;
      };

      this.bootResolve = () => {
        bootResolve();
        this.phase = 'idle';
        this.ready = true;
        resolve(true);
      };
      this.bootReject = (error) => {
        bootResolve();
        this.phase = 'error';
        reject(error);
      };

      try {
        const workerSource = `importScripts(${JSON.stringify(source.js)});`;
        const blob = new Blob([workerSource], { type: 'text/javascript' });
        this.blobUrl = URL.createObjectURL(blob);
        const workerUrl = `${this.blobUrl}#${encodeURIComponent(source.wasm)}`;
        this.worker = new Worker(workerUrl);
        this.worker.onmessage = (event) => this.handleMessage(String(event.data));
        this.worker.onerror = (event) => this.handleWorkerError(event);
        this.worker.postMessage('uci');
      } catch (error) {
        this.failBoot(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  handleMessage(line) {
    if (this.phase === 'boot') {
      if (line === 'uciok') {
        this.worker.postMessage('setoption name Threads value 1');
        this.worker.postMessage('setoption name Hash value 32');
        this.worker.postMessage('setoption name MultiPV value 2');
        this.worker.postMessage('setoption name UCI_AnalyseMode value true');
        this.worker.postMessage('isready');
        return;
      }
      if (line === 'readyok') {
        this.bootResolve?.();
        return;
      }
      return;
    }

    if (this.discarding) {
      if (line.startsWith('bestmove')) {
        this.finishDiscard();
      }
      return;
    }

    if (!this.currentTask) return;

    if (line.startsWith('info ')) {
      this.handleInfo(line, this.currentTask);
    } else if (line.startsWith('bestmove')) {
      this.finishSearch(line, this.currentTask);
    }
  }

  handleInfo(line, task) {
    if (!line.includes(' pv ')) return;

    const depthMatch = line.match(/\bdepth (\d+)\b/);
    const multipvMatch = line.match(/\bmultipv (\d+)\b/);
    const scoreMatch = line.match(/\bscore (cp|mate) (-?\d+)(?: (lowerbound|upperbound))?/);
    if (!depthMatch || !scoreMatch) return;

    const depth = Number(depthMatch[1]);
    if (!Number.isFinite(depth)) return;
    if (depth < task.maxDepth) return;
    if (depth > task.maxDepth) {
      task.maxDepth = depth;
      this.lines.clear();
    }

    const pvMatch = line.match(/\bpv (.+)$/);
    if (!pvMatch) return;
    const scoreType = scoreMatch[1];
    const rawScore = Number(scoreMatch[2]);
    const score = scoreType === 'mate' ? mateToScore(rawScore) : rawScore;
    const multipv = Number(multipvMatch?.[1] || 1);
    const pv = pvMatch[1].trim().split(/\s+/);

    this.lines.set(multipv, {
      multipv,
      depth,
      score,
      mate: scoreType === 'mate' ? rawScore : null,
      pv
    });
  }

  finishSearch(line, task) {
    if (!task) return;
    window.clearTimeout(task.watchdog);
    task.watchdog = null;
    this.currentTask = null;

    const tokens = line.trim().split(/\s+/);
    const bestToken = tokens[1] || '(none)';
    const lines = Array.from(this.lines.values())
      .filter((entry) => entry.pv && entry.pv.length)
      .sort((a, b) => a.multipv - b.multipv);
    const primary = lines.find((entry) => entry.multipv === 1) || lines[0] || null;
    const result = {
      bestUci: bestToken === '(none)' ? null : bestToken,
      score: primary?.score ?? 0,
      depth: task.maxDepth,
      lines,
      aborted: Boolean(task.timedOut)
    };

    task.resolve(result);
    window.setTimeout(() => this.pump(), 0);
  }

  analyze(fen, { depth = 6 } = {}) {
    if (!this.ready || !this.worker) {
      return Promise.reject(new Error('Stockfish is not ready.'));
    }

    return new Promise((resolve, reject) => {
      this.queue.push({ fen, depth, resolve, reject });
      this.pump();
    });
  }

  pump() {
    if (!this.ready || !this.worker || this.currentTask || this.discarding || !this.queue.length) {
      return;
    }

    const task = this.queue.shift();
    this.currentTask = task;
    this.lines.clear();
    task.maxDepth = 0;
    task.timedOut = false;

    task.watchdog = window.setTimeout(() => {
      if (this.currentTask !== task) return;
      task.timedOut = true;
      try {
        this.worker.postMessage('stop');
      } catch {
        this.failAll(new Error('Stockfish stopped responding.'));
      }
    }, 16000);

    try {
      this.worker.postMessage(`position fen ${task.fen}`);
      this.worker.postMessage(`go depth ${task.depth}`);
    } catch (error) {
      this.failTask(task, error);
    }
  }

  cancelAll() {
    const pending = this.queue.splice(0);
    for (const task of pending) {
      task.resolve({ cancelled: true });
    }

    if (this.currentTask) {
      const task = this.currentTask;
      window.clearTimeout(task.watchdog);
      task.watchdog = null;
      this.currentTask = null;
      this.discarding = true;

      try {
        this.worker?.postMessage('stop');
      } catch {
        /* The worker may already be gone. */
      }

      window.clearTimeout(this.discardTimer);
      this.discardTimer = window.setTimeout(() => {
        this.finishDiscard();
      }, 1200);

      task.resolve({ cancelled: true });
    }
  }

  finishDiscard() {
    window.clearTimeout(this.discardTimer);
    this.discardTimer = null;
    this.discarding = false;
    window.setTimeout(() => this.pump(), 0);
  }

  failTask(task, error) {
    window.clearTimeout(task.watchdog);
    task.watchdog = null;
    if (this.currentTask === task) this.currentTask = null;
    task.reject(error instanceof Error ? error : new Error(String(error)));
    window.setTimeout(() => this.pump(), 0);
  }

  failAll(error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    this.ready = false;
    this.phase = 'error';

    if (this.currentTask) {
      const task = this.currentTask;
      window.clearTimeout(task.watchdog);
      task.watchdog = null;
      this.currentTask = null;
      task.reject(failure);
    }

    const pending = this.queue.splice(0);
    for (const task of pending) task.reject(failure);

    this.onFatalError?.(failure);
  }

  handleWorkerError(event) {
    const message = event?.message || 'The Stockfish worker stopped unexpectedly.';
    const error = new Error(message);
    if (this.phase === 'boot') {
      this.failBoot(error);
    } else {
      console.warn('Stockfish worker error:', message);
      this.failAll(error);
    }
  }

  failBoot(error) {
    if (this.phase !== 'boot') return;
    window.clearTimeout(this.bootTimer);
    this.bootTimer = null;
    const reject = this.bootReject;
    this.bootReject = null;
    this.bootResolve = null;
    this.phase = 'error';
    reject?.(error instanceof Error ? error : new Error(String(error)));
  }

  shutdownWorker() {
    window.clearTimeout(this.bootTimer);
    window.clearTimeout(this.discardTimer);
    this.bootTimer = null;
    this.discardTimer = null;
    this.ready = false;
    this.phase = 'idle';
    this.discarding = false;

    if (this.currentTask) {
      window.clearTimeout(this.currentTask.watchdog);
      this.currentTask.resolve({ cancelled: true });
      this.currentTask = null;
    }
    for (const task of this.queue.splice(0)) task.resolve({ cancelled: true });

    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      try {
        this.worker.terminate();
      } catch {
        /* Ignore. */
      }
      this.worker = null;
    }

    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = '';
    }
  }

  terminate() {
    this.shutdownWorker();
  }
}

function mateToScore(mateDistance) {
  const distance = Math.abs(Number(mateDistance) || 0);
  if (distance === 0) return -MATE_SCORE;
  return mateDistance > 0 ? MATE_SCORE - distance * 100 : -MATE_SCORE + distance * 100;
}

async function initialiseStockfish() {
  const client = new StockfishClient();
  client.onFatalError = () => {
    state.stockfishReady = false;
    if (!state.reviewBusy && !state.lookupBusy) refreshEngineLabel();
  };

  try {
    await client.init(14000);
    state.stockfish = client;
    state.stockfishReady = true;
    if (!state.reviewBusy && !state.lookupBusy) refreshEngineLabel();
    return true;
  } catch (error) {
    console.warn('Stockfish unavailable; using the local engine.', error);
    client.terminate();
    state.stockfish = null;
    state.stockfishReady = false;
    if (!state.reviewBusy && !state.lookupBusy) refreshEngineLabel();
    return false;
  }
}

function stockfishDepthForGame(totalPlies) {
  if (totalPlies > 120) return 4;
  if (totalPlies > 80) return 5;
  if (totalPlies > 45) return 6;
  return 7;
}

async function waitForStockfishReview(token) {
  if (state.stockfishReady && state.stockfish) return true;
  if (!state.stockfishInitPromise) return false;

  updateBoardOverlay(0, 'Starting Stockfish 16…');
  ui.boardOverlayText.textContent = 'Loading the analysis engine. The game will start automatically.';
  const ready = await Promise.race([
    state.stockfishInitPromise,
    sleep(9000).then(() => false)
  ]);

  if (token !== state.analysisToken) return false;
  return Boolean(ready && state.stockfishReady && state.stockfish);
}

function terminalAnalysisForPosition(index) {
  const info = state.positionInfo?.[index];
  return {
    score: info?.checkmate ? -MATE_SCORE : 0,
    bestMove: null,
    scoredMoves: [],
    secondScore: null,
    turn: info?.turn || sideToMoveFromFen(state.positions[index]),
    terminal: info?.checkmate ? 'checkmate' : info?.draw ? 'draw' : 'terminal'
  };
}

function analyseFenWithStockfish(fen, index) {
  const raw = state.stockfish.analyze(fen, {
    depth: stockfishDepthForGame(state.positions.length)
  });

  return raw.then((result) => {
    if (!result || result.cancelled) return null;
    if (result.aborted) throw new Error('Stockfish needed more time for this position.');
    return buildAnalysisFromStockfish(result, fen, index);
  });
}

function buildAnalysisFromStockfish(raw, fen, index) {
  const turn = state.positionInfo?.[index]?.turn || sideToMoveFromFen(fen);
  const converted = [];
  const seen = new Set();

  for (const line of raw.lines) {
    const uci = line.pv?.[0];
    if (!uci || seen.has(uci)) continue;
    seen.add(uci);
    const move = uciToLegalMove(fen, uci);
    if (!move) continue;
    converted.push({ ...move, score: line.score, multipv: line.multipv });
  }

  const topUci = raw.bestUci || converted[0]?.lan || null;
  let bestMove = topUci ? converted.find((move) => move.lan === topUci) : null;
  if (!bestMove && topUci) {
    const fallbackMove = uciToLegalMove(fen, topUci);
    if (fallbackMove) bestMove = { ...fallbackMove, score: raw.score, multipv: 1 };
  }
  if (!bestMove) bestMove = converted[0] || null;

  converted.sort((a, b) => b.score - a.score || a.multipv - b.multipv);
  const secondScore = converted.find((move) => !bestMove || move.lan !== bestMove.lan)?.score ?? null;

  return {
    score: Number.isFinite(raw.score) ? raw.score : 0,
    bestMove,
    scoredMoves: converted,
    secondScore,
    turn,
    terminal: null,
    source: 'stockfish',
    depth: raw.depth
  };
}

function uciToLegalMove(fen, uci) {
  if (!uci || uci.length < 4) return null;
  try {
    const game = new state.Chess(fen);
    return game.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined
    });
  } catch {
    return null;
  }
}

/* ============================================================================
   4b. Local analysis engine
   ----------------------------------------------------------------------------
   The fallback engine uses a material + piece-square-table evaluation and a
   two-ply principal-variation search with root alpha-beta pruning. It keeps the
   review fully functional when the Stockfish CDN or WASM support is unavailable.
   ========================================================================== */

class ReviewEngine {
  constructor(ChessClass, options = {}) {
    this.Chess = ChessClass;
    this.maxNodes = options.quick ? 7000 : 52000;
    this.nodes = 0;
    this.aborted = false;
  }

  analyze(fen) {
    this.nodes = 0;
    this.aborted = false;
    const game = new this.Chess(fen);
    const turn = game.turn();

    if (game.isCheckmate()) {
      return {
        score: -MATE_SCORE,
        bestMove: null,
        scoredMoves: [],
        secondScore: null,
        turn,
        terminal: 'checkmate'
      };
    }

    if (game.isDraw()) {
      return {
        score: 0,
        bestMove: null,
        scoredMoves: [],
        secondScore: null,
        turn,
        terminal: 'draw'
      };
    }

    const moves = this.orderMoves(game, game.moves({ verbose: true }));
    const scoredMoves = [];
    let alpha = -Infinity;
    let bestScore = -Infinity;
    let bestMove = null;

    for (const move of moves) {
      if (this.aborted) break;
      let score;

      game.move({ from: move.from, to: move.to, promotion: move.promotion });
      if (game.isCheckmate()) {
        score = MATE_SCORE - 1;
      } else if (game.isDraw()) {
        score = 0;
      } else {
        score = -this.negamax(game, SEARCH_DEPTH - 1, -Infinity, -alpha, 1);
      }
      game.undo();

      scoredMoves.push({ ...move, score, exact: score > alpha });
      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
        alpha = score;
      }
    }

    scoredMoves.sort((a, b) => b.score - a.score || a.san.localeCompare(b.san));
    const best = scoredMoves[0] || null;
    const bestRecord = best ? scoredMoves.find((move) => bestMove && move.lan === bestMove.lan) || best : null;

    return {
      score: bestRecord ? bestRecord.score : this.evaluateForTurn(game),
      bestMove: bestRecord,
      scoredMoves,
      secondScore: scoredMoves[1]?.score ?? null,
      turn,
      terminal: game.isGameOver() ? 'terminal' : null,
      aborted: this.aborted
    };
  }

  negamax(game, depth, alpha, beta, ply) {
    this.nodes += 1;
    if (this.nodes > this.maxNodes) {
      this.aborted = true;
      return this.evaluateForTurn(game);
    }

    if (depth <= 0) {
      return this.quiescence(game, alpha, beta, ply, QUIESCENCE_DEPTH);
    }

    const moves = this.orderMoves(game, game.moves({ verbose: true }));
    if (!moves.length) {
      return game.inCheck() ? -MATE_SCORE + ply : 0;
    }

    let bestScore = -Infinity;
    for (const move of moves) {
      game.move({ from: move.from, to: move.to, promotion: move.promotion });
      let score;
      if (move.san.includes('#')) {
        score = MATE_SCORE - ply;
      } else {
        score = -this.negamax(game, depth - 1, -beta, -alpha, ply + 1);
      }
      game.undo();

      if (score > bestScore) bestScore = score;
      if (bestScore > alpha) alpha = bestScore;
      if (alpha >= beta) break;
      if (this.aborted) break;
    }

    return Number.isFinite(bestScore) ? bestScore : this.evaluateForTurn(game);
  }

  quiescence(game, alpha, beta, ply, depth) {
    this.nodes += 1;
    if (this.nodes > this.maxNodes) {
      this.aborted = true;
      return this.evaluateForTurn(game);
    }

    const standPat = this.evaluateForTurn(game);
    if (depth <= 0) return standPat;
    if (standPat >= beta) return beta;

    let bestScore = standPat;
    if (standPat > alpha) alpha = standPat;

    const allMoves = game.moves({ verbose: true });
    const tacticalMoves = this.orderMoves(
      game,
      allMoves.filter((move) => move.captured || move.promotion)
    );
    if (!allMoves.length) {
      return game.inCheck() ? -MATE_SCORE + ply : 0;
    }

    for (const move of tacticalMoves) {
      game.move({ from: move.from, to: move.to, promotion: move.promotion });
      let score;
      if (move.san.includes('#')) {
        score = MATE_SCORE - ply;
      } else {
        score = -this.quiescence(game, -beta, -alpha, ply + 1, depth - 1);
      }
      game.undo();

      if (score > bestScore) bestScore = score;
      if (bestScore > alpha) alpha = bestScore;
      if (alpha >= beta) break;
      if (this.aborted) break;
    }

    return bestScore;
  }

  evaluateForTurn(game) {
    const whiteScore = this.evaluatePosition(game);
    return game.turn() === 'w' ? whiteScore : -whiteScore;
  }

  evaluatePosition(game) {
    const board = game.board();
    const kings = { w: null, b: null };
    const pieces = { w: [], b: [] };
    const pawnFiles = { w: Array(8).fill(0), b: Array(8).fill(0) };
    let nonPawnMaterial = 0;
    let whiteScore = 0;
    let bishops = { w: 0, b: 0 };
    let rooks = { w: [], b: [] };
    let pawnSquares = { w: [], b: [] };

    for (let row = 0; row < 8; row += 1) {
      for (let file = 0; file < 8; file += 1) {
        const piece = board[row][file];
        if (!piece) continue;
        const color = piece.color;
        const type = piece.type;
        pieces[color].push({ type, row, file, square: `${FILES[file]}${8 - row}` });
        if (type === 'k') {
          kings[color] = { row, file };
          continue;
        }

        if (type === 'p') {
          pawnFiles[color][file] += 1;
          pawnSquares[color].push({ row, file });
        } else {
          nonPawnMaterial += PIECE_VALUES[type];
        }
        if (type === 'b') bishops[color] += 1;
        if (type === 'r') rooks[color].push({ row, file });
      }
    }

    const phase = clamp(nonPawnMaterial / 6400, 0, 1);
    for (const color of ['w', 'b']) {
      for (const piece of pieces[color]) {
        const tableRow = color === 'w' ? piece.row : 7 - piece.row;
        const tableIndex = tableRow * 8 + piece.file;
        let pstValue = PST[piece.type]?.[tableIndex] || 0;

        if (piece.type === 'k') {
          pstValue = PST.kEnd[tableIndex] * (1 - phase) + PST.kMid[tableIndex] * phase;
        }

        const value = PIECE_VALUES[piece.type] + pstValue;
        whiteScore += color === 'w' ? value : -value;
      }
    }

    if (bishops.w >= 2) whiteScore += 28;
    if (bishops.b >= 2) whiteScore -= 28;

    for (const color of ['w', 'b']) {
      const sign = color === 'w' ? 1 : -1;
      const ownFiles = pawnFiles[color];
      const enemyFiles = pawnFiles[color === 'w' ? 'b' : 'w'];

      for (let file = 0; file < 8; file += 1) {
        if (ownFiles[file] > 1) whiteScore -= sign * 12 * (ownFiles[file] - 1);
        if (ownFiles[file] > 0) {
          const left = file > 0 ? ownFiles[file - 1] : 0;
          const right = file < 7 ? ownFiles[file + 1] : 0;
          if (left === 0 && right === 0) whiteScore -= sign * 14;
        }
      }

      for (const pawn of pawnSquares[color]) {
        const direction = color === 'w' ? -1 : 1;
        let passed = true;
        for (const file of [pawn.file - 1, pawn.file, pawn.file + 1]) {
          if (file < 0 || file > 7) continue;
          for (let row = pawn.row + direction; row >= 0 && row <= 7; row += direction) {
            const piece = board[row][file];
            if (piece && piece.color !== color && piece.type === 'p') {
              passed = false;
              break;
            }
          }
          if (!passed) break;
        }
        if (passed) {
          const rankProgress = color === 'w' ? 6 - pawn.row : pawn.row - 1;
          const passedBonus = [0, 8, 18, 34, 58, 92, 130, 0][clamp(rankProgress, 0, 7)];
          whiteScore += sign * passedBonus;
        }
      }

      for (const rook of rooks[color]) {
        if (enemyFiles[rook.file] === 0) {
          whiteScore += sign * (ownFiles[rook.file] === 0 ? 16 : 8);
        }
      }

      if (kings[color]) {
        const king = kings[color];
        const shieldFile = king.file;
        const shieldRank = king.row + (color === 'w' ? -1 : 1);
        if (shieldRank >= 0 && shieldRank < 8) {
          for (const file of [shieldFile - 1, shieldFile, shieldFile + 1]) {
            if (file < 0 || file > 7) continue;
            const piece = board[shieldRank][file];
            if (piece && piece.type === 'p' && piece.color === color) {
              whiteScore += sign * 7;
            }
          }
        }
      }
    }

    return Math.round(whiteScore);
  }

  orderMoves(game, moves) {
    return moves
      .map((move) => {
        let score = 0;
        if (move.captured) score += 1000 + PIECE_VALUES[move.captured] * 10 - PIECE_VALUES[move.piece];
        if (move.promotion) score += 900;
        if (move.san.includes('#')) score += 5000;
        else if (move.san.includes('+')) score += 80;
        if (move.flags.includes('k') || move.flags.includes('q')) score += 30;
        return { move, score };
      })
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.move);
  }
}

/* ============================================================================
   5. Review construction, move classification and performance
   ========================================================================== */

async function openReview({ gameData, pgn, reviewedColor, reviewedUsername, source }) {
  stopPlayback();
  cancelScheduledCoachWork();
  cancelSpeech();
  cancelKokoroPrefetches();
  state.stockfish?.cancelAll();
  state.analysisToken += 1;
  const token = state.analysisToken;

  let parsed;
  try {
    parsed = parseGameToPositions(state.Chess, pgn);
  } catch (error) {
    console.error('Could not open game:', error);
    showToast(error?.message || 'That game could not be loaded.', 'error', 5200);
    if (source === 'chesscom') setLookupError(error?.message || 'That game could not be loaded. Try a different game.');
    return;
  }

  state.lastFocusedBeforeReview = document.activeElement;
  state.gameData = gameData;
  state.gameSource = source;
  state.pgn = pgn;
  state.headers = parsed.headers;
  state.moves = parsed.moves;
  state.positions = parsed.positions;
  state.positionInfo = buildPositionInfo(state.Chess, parsed.positions);
  state.analyses = [];
  state.gradedMoves = [];
  state.highlightPlies = [];
  state.highlightPlySet = new Set();
  state.guidedHintShown = false;
  state.currentIndex = 0;
  resetGameLesson();
  updateHighlightCounter();
  state.reviewedColor = reviewedColor === 'b' ? 'b' : 'w';
  state.reviewedUsername = reviewedUsername;
  state.orientation = state.reviewedColor === 'w' ? 'white' : 'black';
  state.analysisDone = false;
  state.playing = false;
  state.provisionalPrefetchStarted = false;
  state.engine = new ReviewEngine(state.Chess);

  showReviewView();
  renderReviewHeader(gameData, source);
  if (state.voiceEnabled) {
    allowKokoroRetry();
    ensureKokoroReady().catch((error) => {
      console.warn('Natural voice model unavailable:', error?.message || error);
    });
  }
  renderBoard();
  renderPlayers();
  renderArrows();
  renderMoveListLoading();
  renderPerformanceLoading();
  renderCoachLoadingState();
  updateNavigationUI();
  resetEvalUI();
  showBoardOverlay({
    title: 'Teaching the engine your game',
    message: 'Checking tactics, material and king safety.',
    progress: 0,
    label: 'Starting review…'
  });
  setAnalysisBusy(true);
  setEngineState('busy', 'Reviewing game');
  ui.newGameBtn.hidden = false;

  await sleep(40);
  if (token !== state.analysisToken) return;

  await runAnalysis(token);
}

function showReviewView() {
  ui.landingView.hidden = true;
  ui.reviewView.hidden = false;
  ui.newGameBtn.hidden = false;
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function showLandingView() {
  ui.reviewView.hidden = true;
  ui.landingView.hidden = false;
  ui.newGameBtn.hidden = true;
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function returnToLanding(focusUsername = false) {
  state.analysisToken += 1;
  state.stockfish?.cancelAll();
  stopPlayback();
  closeGameLesson();
  resetGameLesson();
  cancelScheduledCoachWork();
  cancelSpeech();
  cancelKokoroPrefetches();
  setAnalysisBusy(false);
  showBoardOverlay(null);
  showLandingView();

  if (focusUsername) {
    window.setTimeout(() => {
      if (state.lookupGames.length) {
        ui.libraryPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        const firstGame = ui.gamesList.querySelector('.game-card');
        (firstGame || ui.usernameInput).focus({ preventScroll: true });
      } else {
        ui.usernameInput.focus();
      }
    }, 40);
  }
}

function renderReviewHeader(gameData, source) {
  const white = gameData?.white || {};
  const black = gameData?.black || {};
  const whiteName = formatPlayerName(white.username || state.headers.White || 'White');
  const blackName = formatPlayerName(black.username || state.headers.Black || 'Black');
  const result = state.headers.Result || gameResultFromPlayers(white, black);
  const date = formatGameHeaderDate(state.headers.Date, gameData?.end_time);
  const event = state.headers.Event && state.headers.Event !== '?' ? state.headers.Event : source === 'demo' ? 'A classic lesson' : 'Chess.com game';
  const time = formatTimeControl(gameData || {});

  ui.reviewTitle.textContent = `${whiteName} vs ${blackName}`;
  ui.reviewResult.textContent = result || '—';
  ui.reviewResult.hidden = !result;
  const bits = [event, formatTimeControlShort(gameData), date].filter(Boolean);
  ui.reviewSubtitle.textContent = bits.join(' · ');

  const playerName = state.reviewedColor === 'w' ? whiteName : blackName;
  ui.reviewedAs.textContent = `Reviewing ${playerName} · ${SIDE_NAMES[state.reviewedColor]}`;
  ui.reviewedAs.classList.toggle('is-black', state.reviewedColor === 'b');
  ui.reviewedAs.hidden = false;

  if (gameData?.url) {
    ui.gameLink.href = gameData.url;
    ui.gameLink.hidden = false;
  } else {
    ui.gameLink.hidden = true;
    ui.gameLink.removeAttribute('href');
  }

  const opening = state.headers.Opening || '';
  const openingFallback = source === 'demo' ? 'Paris Opera Game · 1858' : 'Engine-reviewed standard game';
  byId('moveListTitle').textContent = opening || openingFallback;
}

function gameResultFromPlayers(white, black) {
  const whiteResult = String(white.result || '').toLowerCase();
  const blackResult = String(black.result || '').toLowerCase();
  if (whiteResult === 'win') return '1-0';
  if (blackResult === 'win') return '0-1';
  if (whiteResult && blackResult) return '½-½';
  return '';
}

function formatGameHeaderDate(dateString, endTime) {
  if (endTime) return formatDate(endTime);
  if (!dateString || dateString === '?') return '';
  const parts = String(dateString).split('.');
  if (parts.length < 2) return dateString;
  const year = parts[0];
  const month = Number(parts[1]);
  if (!Number.isFinite(month) || month < 1 || month > 12) return year;
  const date = new Date(Number(year), month - 1, 1);
  return new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' }).format(date);
}

function formatTimeControlShort(game) {
  if (!game) return '';
  const raw = String(game.time_control || '').trim();
  if (!raw || raw === '-') return game.time_class ? game.time_class.charAt(0).toUpperCase() + game.time_class.slice(1) : '';
  if (raw.includes('/')) return 'Daily';
  const [base, increment] = raw.split('+');
  const seconds = Number(base);
  if (!Number.isFinite(seconds)) return '';
  const minutes = seconds >= 60 ? Math.round(seconds / 60) : `${seconds}s`;
  return increment && Number(increment) > 0 ? `${minutes}+${increment}` : `${minutes} min`;
}

async function runAnalysis(token) {
  const total = state.positions.length;
  state.analyses = [];

  setEngineState('busy', 'Starting engine');
  const useStockfish = await waitForStockfishReview(token);
  if (token !== state.analysisToken) return;

  let stockfishActive = useStockfish;
  let localEngine = state.engine;
  const stockfishDepth = stockfishDepthForGame(total);

  if (stockfishActive) {
    setEngineState('busy', 'Stockfish · 0%');
    if (ui.enginePill) ui.enginePill.title = `Stockfish 16 · depth ${stockfishDepth}`;
  }

  for (let index = 0; index < total; index += 1) {
    if (token !== state.analysisToken) return;

    let analysis = null;
    const position = state.positionInfo?.[index];

    if (stockfishActive) {
      if (position?.checkmate || position?.draw || position?.stalemate) {
        analysis = terminalAnalysisForPosition(index);
      } else {
        try {
          analysis = await analyseFenWithStockfish(state.positions[index], index);
          if (token !== state.analysisToken) return;
          if (!analysis) throw new Error('Stockfish cancelled this position.');
        } catch (error) {
          if (token !== state.analysisToken) return;
          console.warn(`Stockfish failed at position ${index}; falling back to the local engine.`, error);
          stockfishActive = false;
          setEngineState('busy', 'Local engine');
          if (ui.enginePill) ui.enginePill.title = 'Local fallback engine';
          analysis = null;
        }
      }
    }

    if (!analysis) {
      try {
        analysis = localEngine.analyze(state.positions[index]);
      } catch (error) {
        console.error(`Analysis failed at position ${index}:`, error);
        analysis = {
          score: evaluatePositionQuick(state.positions[index], state.Chess),
          bestMove: null,
          scoredMoves: [],
          secondScore: null,
          turn: sideToMoveFromFen(state.positions[index]),
          terminal: null,
          failed: true
        };
      }
    }

    state.analyses.push(analysis);

    const progress = ((index + 1) / total) * 100;
    const engineName = stockfishActive ? 'Stockfish 16' : 'Local engine';
    updateBoardOverlay(progress, `${engineName}: position ${index + 1} of ${total}…`);
    setEngineState('busy', `${stockfishActive ? 'Stockfish' : 'Local'} · ${Math.round(progress)}%`);

    if (!state.provisionalPrefetchStarted && progress >= 25) {
      prefetchEarlyGuidedNarration();
    }

    await yieldToBrowser();
    if (token !== state.analysisToken) return;
  }

  if (token !== state.analysisToken) return;

  state.analysisEngine = stockfishActive ? 'stockfish' : 'local';
  state.gradedMoves = gradeAllMoves();
  state.highlightPlies = buildHighlightPlies();
  state.highlightPlySet = new Set(state.highlightPlies);
  state.lesson = buildGameLesson();
  state.lessonGeminiLoaded = false;
  state.analysisDone = true;
  state.currentIndex = 0;
  if (ui.lessonBtn) ui.lessonBtn.hidden = false;
  setEngineState('ready', 'Review ready');
  if (ui.enginePill) {
    ui.enginePill.title = stockfishActive
      ? 'Review completed with Stockfish 16'
      : 'Review completed with the local fallback engine';
  }
  showBoardOverlay(null);
  setAnalysisBusy(false);

  renderMoveList();
  updateHighlightCounter();
  renderPerformance();
  renderBoard();
  renderPlayers();
  renderArrows();
  updateNavigationUI();
  updateEvalUI();
  renderCoachForCurrentPosition({ allowGemini: false, autoSpeak: false });
  setCoachStatus('Ready');
  ui.moveListEmpty.hidden = true;
  scheduleInitialGuidedPrefetch();

  ui.boardOverlayTitle.textContent = 'Teaching the engine your game';
}

function gradeAllMoves() {
  const { moves, analyses, positions, reviewedColor } = state;

  return moves.map((move, index) => {
    const before = analyses[index] || {
      score: evaluatePositionQuick(positions[index], state.Chess),
      bestMove: null,
      scoredMoves: [],
      secondScore: null
    };
    const after = analyses[index + 1] || { score: 0, bestMove: null, scoredMoves: [] };
    const afterTurn = state.positionInfo?.[index + 1]?.turn || sideToMoveFromFen(positions[index + 1]);
    const actualScoreFromMover = afterTurn === move.color ? after.score : -after.score;
    const beforeScore = before.score;
    const beforeWp = winProbability(beforeScore);
    const afterWp = winProbability(actualScoreFromMover);
    const wpLoss = clamp(beforeWp - afterWp, 0, 1);

    const beforeIsMate = isMateScore(beforeScore);
    const stillHasMate = isMateScore(actualScoreFromMover);
    const bestMove = before.bestMove || null;
    const isBest = Boolean(bestMove && bestMove.lan && bestMove.lan === move.lan);
    const isBook = index < BOOK_MAX_PLIES && isBookMove(moves.slice(0, index).map((m) => m.san), move.san);
    const afterInfo = state.positionInfo?.[index + 1];
    const checkmate = Boolean(afterInfo?.checkmate);
    const secondBestScore = before.secondScore ?? null;
    const criticalGap = secondBestScore !== null ? winProbability(beforeScore) - winProbability(secondBestScore) : 0;
    const moverEvalAfter = actualScoreFromMover;
    const moverEvalBefore = beforeScore;

    let id;
    if (isBook && !checkmate) {
      id = 'book';
    } else if (isBrilliantMove({ move, beforeScore, afterScoreFromMover: actualScoreFromMover, isBest, isBook, checkmate, afterAnalysis: after, wpLoss })) {
      id = 'brilliant';
    } else if (isBest && criticalGap >= 0.15 && Math.abs(moverEvalBefore) < 850 && !checkmate) {
      id = 'great';
    } else if (isBest || checkmate) {
      id = 'best';
    } else if (beforeIsMate && !stillHasMate) {
      id = moverEvalAfter < 0 ? 'blunder' : moverEvalAfter > 200 ? 'mistake' : 'blunder';
    } else if (wpLoss <= 0.025) {
      id = 'excellent';
    } else if (wpLoss <= 0.075) {
      id = 'good';
    } else if (wpLoss <= 0.16) {
      id = 'inaccuracy';
    } else if (wpLoss <= 0.27) {
      id = 'mistake';
    } else {
      id = 'blunder';
    }

    const beforeTurn = state.positionInfo?.[index]?.turn || sideToMoveFromFen(positions[index]);
    const whiteBefore = positionToWhiteScore(beforeScore, beforeTurn);
    const whiteAfter = positionToWhiteScore(after.score, afterTurn);

    return {
      ...move,
      index,
      ply: index + 1,
      grade: CLASSIFICATIONS[id],
      isUserMove: move.color === reviewedColor,
      isBest,
      isBook,
      checkmate,
      wpLoss,
      beforeScore,
      actualScore: actualScoreFromMover,
      evalWhiteBefore: whiteBefore,
      evalWhiteAfter: whiteAfter,
      bestMove,
      bestSan: bestMove?.san || null,
      beforeTurn,
      afterTurn,
      moveNumber: move.moveNumber || parseMoveNumber(positions[index])
    };
  });
}

function isBrilliantMove({
  move,
  beforeScore,
  afterScoreFromMover,
  isBest,
  isBook,
  checkmate,
  afterAnalysis,
  wpLoss
}) {
  if (isBook || checkmate) return false;
  if (!isBest && wpLoss > 0.095) return false;
  if (move.piece === 'p') return false;
  if ((PIECE_VALUES[move.piece] || 0) < 300) return false;
  if ((beforeScore || 0) < 30) return false;
  if ((afterScoreFromMover || 0) < 0) return false;

  const reply = afterAnalysis?.bestMove;
  if (!reply || !reply.captured) return false;
  if (reply.to !== move.to) return false;

  const sacrificedValue = (PIECE_VALUES[move.piece] || 0) - (PIECE_VALUES[move.captured] || 0);
  return sacrificedValue >= 180;
}

function buildHighlightPlies() {
  const plies = new Set();
  const teachableGrades = new Set(['brilliant', 'great', 'inaccuracy', 'mistake', 'blunder']);

  for (const move of state.gradedMoves) {
    if (teachableGrades.has(move.grade.id)) plies.add(move.ply);
  }

  const finalMove = state.gradedMoves[state.gradedMoves.length - 1];
  if (finalMove) plies.add(finalMove.ply);

  return Array.from(plies).sort((a, b) => a - b);
}

function updateHighlightCounter() {
  if (!ui.highlightCounter || !ui.highlightCount) return;
  const count = state.highlightPlies.length;
  ui.highlightCounter.hidden = count === 0;
  ui.highlightCount.textContent = String(count);
  ui.highlightCounter.title = count
    ? `Play jumps between ${count} key moment${count === 1 ? '' : 's'}`
    : 'No key moments in this game';
}

function renderPerformanceLoading() {
  if (!ui.reviewSummary) return;
  ui.reviewSummary.hidden = false;
  ui.accuracyValue.textContent = '--';
  ui.accuracyRing.style.setProperty('--accuracy', '0');
  ui.performanceTitle.textContent = 'Analyzing…';
  ui.performanceNote.textContent = 'Coach is checking every move.';
  ui.gradeBreakdown.innerHTML = '<span class="grade-empty-note">Learning the shape of this game…</span>';
  if (ui.lessonBtn) ui.lessonBtn.hidden = true;
}

function calculatePerformance() {
  const userMoves = state.gradedMoves.filter((move) => move.isUserMove);
  const scoredMoves = userMoves.filter((move) => move.grade.id !== 'book');
  const accuracy = scoredMoves.length
    ? Math.round(
        scoredMoves.reduce((sum, move) => {
          const moveAccuracy = 100 - move.wpLoss * 210;
          return sum + clamp(moveAccuracy, 0, 100);
        }, 0) / scoredMoves.length
      )
    : null;

  const counts = Object.fromEntries(GRADE_ORDER.map((key) => [key, 0]));
  for (const move of userMoves) {
    if (counts[move.grade.id] !== undefined) counts[move.grade.id] += 1;
  }

  return { userMoves, scoredMoves, accuracy, counts };
}

function renderPerformance() {
  const { userMoves, accuracy, counts } = calculatePerformance();
  ui.reviewSummary.hidden = false;

  ui.accuracyValue.textContent = accuracy === null ? '—' : String(accuracy);
  ui.accuracyRing.style.setProperty('--accuracy', String(accuracy ?? 0));
  ui.performanceTitle.textContent = performanceLabel(accuracy);
  const mistakes = counts.inaccuracy + counts.mistake + counts.blunder;
  const momentCount = state.highlightPlies.length;
  ui.performanceNote.textContent = `${userMoves.length} move${userMoves.length === 1 ? '' : 's'} reviewed · ${mistakes} key error${mistakes === 1 ? '' : 's'} · ${momentCount} key moment${momentCount === 1 ? '' : 's'}`;

  const visibleCounts = GRADE_STAT_ORDER.filter((key) => counts[key] > 0);
  if (!visibleCounts.length) {
    ui.gradeBreakdown.innerHTML = '<span class="grade-empty-note">No classified moves for this side yet.</span>';
    return;
  }

  ui.gradeBreakdown.innerHTML = visibleCounts.map((key) => {
    const cls = CLASSIFICATIONS[key];
    return `
      <span class="grade-stat" title="${escapeHTML(cls.label)}">
        ${classificationBadge(cls)}
        <strong>${counts[key]}</strong>
        <span>${escapeHTML(cls.label)}</span>
      </span>
    `;
  }).join('');
}

function performanceLabel(accuracy) {
  if (accuracy === null) return 'Not enough moves';
  if (accuracy >= 92) return 'Surgical precision';
  if (accuracy >= 84) return 'A sharp performance';
  if (accuracy >= 74) return 'A solid outing';
  if (accuracy >= 60) return 'Plenty to build on';
  return 'A tough lesson';
}

/* ============================================================================
   End-of-game coaching lesson
   ========================================================================== */

function inferLessonTheme(move) {
  const reply = state.analyses[move.index + 1]?.bestMove;
  if (reply?.san?.includes('#') || reply?.san?.includes('+')) return 'king';
  if (move.moveNumber <= 10) return 'opening';

  const board = state.positionInfo?.[move.index]?.board || [];
  let nonPawnMaterial = 0;
  for (const row of board) {
    for (const piece of row) {
      if (!piece || piece.type === 'p' || piece.type === 'k') continue;
      nonPawnMaterial += PIECE_VALUES[piece.type] || 0;
    }
  }
  if (nonPawnMaterial <= 2600 || move.moveNumber >= 34) return 'endgame';
  if (reply?.captured || move.bestMove?.captured) return 'tactics';
  return 'positional';
}

function buildLessonMoment(move) {
  const reply = state.analyses[move.index + 1]?.bestMove || null;
  const bestPurpose = move.bestMove ? movePurpose(move.bestMove) : '';
  const betterSan = move.bestSan && move.bestSan !== move.san ? move.bestSan : '';
  const theme = inferLessonTheme(move);

  let consequence;
  if (!reply) {
    consequence = 'let the advantage slip';
  } else if (reply.san.includes('#')) {
    consequence = `allowed ${reply.san}, checkmate`;
  } else if (reply.captured) {
    consequence = `allowed ${reply.san}, winning the ${pieceDescription(reply.captured)}`;
  } else if (reply.san.includes('+')) {
    consequence = `allowed ${reply.san}, a strong check`;
  } else {
    consequence = `allowed ${reply.san} to seize the initiative`;
  }

  const instead = betterSan
    ? `You should have played ${betterSan}${bestPurpose ? `, which ${bestPurpose}` : ''}.`
    : LESSON_THEMES[theme].focus;

  return {
    ply: move.ply,
    moveNumber: move.moveNumber,
    san: move.san,
    grade: move.grade,
    theme,
    consequence,
    betterSan,
    betterPurpose: bestPurpose,
    instead,
    line: `${move.san} ${consequence}.`
  };
}

function analysisFactsLabel() {
  return state.analysisEngine === 'stockfish' ? 'Stockfish' : 'local-engine';
}

function buildGameLesson() {
  const userMoves = state.gradedMoves.filter((move) => move.isUserMove);
  const errors = userMoves
    .filter((move) => ['inaccuracy', 'mistake', 'blunder'].includes(move.grade.id))
    .sort((a, b) => {
      const rank = { blunder: 3, mistake: 2, inaccuracy: 1 };
      return (rank[b.grade.id] - rank[a.grade.id]) || (b.wpLoss - a.wpLoss);
    });

  const topErrors = errors.slice(0, 3);
  const moments = topErrors.map(buildLessonMoment);
  const counts = calculatePerformance().counts;

  if (!errors.length) {
    const strengths = [];
    if (counts.brilliant) strengths.push(`${counts.brilliant} brilliant move${counts.brilliant === 1 ? '' : 's'}`);
    if (counts.great) strengths.push(`${counts.great} great find${counts.great === 1 ? '' : 's'}`);
    if (counts.best) strengths.push(`${counts.best} best move${counts.best === 1 ? '' : 's'}`);
    const strengthText = strengths.length
      ? `You still found ${strengths.slice(0, 2).join(' and ')}.`
      : 'Your decisions stayed under control.';
    return {
      title: LESSON_THEMES.clean.title,
      summary: `You made no costly errors in this game. ${strengthText}`,
      focus: LESSON_THEMES.clean.focus,
      checklist: [...LESSON_THEMES.clean.checklist],
      moments: [],
      errorCount: 0,
      theme: 'clean',
      source: 'local',
      geminiLoaded: false,
      cacheKey: hashString([state.pgn, state.reviewedColor, 'clean'].join('|'))
    };
  }

  const errorThemes = errors.map((move) => inferLessonTheme(move));
  const themeCounts = errorThemes.reduce((acc, theme) => {
    acc[theme] = (acc[theme] || 0) + 1;
    return acc;
  }, {});
  const themeKey = Object.entries(themeCounts)
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return errorThemes.indexOf(a[0]) - errorThemes.indexOf(b[0]);
    })[0]?.[0] || 'positional';
  const theme = LESSON_THEMES[themeKey];
  const top = errors[0];
  const topMoment = moments[0];
  const countText = `${errors.length} key error${errors.length === 1 ? '' : 's'}`;

  let summary;
  if (topMoment && topMoment.betterSan) {
    summary = errors.length === 1
      ? `The lesson comes from move ${top.moveNumber}: ${topMoment.line} ${topMoment.instead}`
      : `Your main leak was ${theme.label} across ${countText}. For example, at move ${top.moveNumber}, ${topMoment.line} ${topMoment.instead}`;
  } else {
    summary = errors.length === 1
      ? `The key lesson comes from move ${top.moveNumber}. ${theme.focus}`
      : `Your main leak was ${theme.label} across ${countText}. ${theme.focus}`;
  }

  return {
    title: theme.title,
    summary,
    focus: theme.focus,
    checklist: [...theme.checklist],
    moments,
    errorCount: errors.length,
    theme: themeKey,
    source: 'local',
    geminiLoaded: false,
    cacheKey: hashString([state.pgn, state.reviewedColor, errors.map((move) => `${move.ply}:${move.san}`).join('|')].join('|'))
  };
}

function resetGameLesson() {
  window.clearTimeout(state.lessonAutoTimer);
  state.lessonAutoTimer = null;
  if (state.lessonAbort) {
    state.lessonAbort.abort();
    state.lessonAbort = null;
  }
  closeGameLesson();
  state.lesson = null;
  state.lessonGeminiLoaded = false;
  state.lessonLoading = false;
  state.lessonAutoShown = false;
  if (ui.lessonBtn) ui.lessonBtn.hidden = true;
}

function renderGameLesson(lesson) {
  if (!lesson || !ui.lessonDialog) return;

  ui.lessonTitle.textContent = lesson.title;
  ui.lessonSummary.textContent = lesson.summary;
  ui.lessonFocus.textContent = lesson.focus;
  ui.lessonChecklist.innerHTML = lesson.checklist
    .filter(Boolean)
    .slice(0, 3)
    .map((tip) => `<li>${escapeHTML(tip)}</li>`)
    .join('');

  const moments = lesson.moments || [];
  ui.lessonMomentsWrap.hidden = moments.length === 0;
  ui.lessonReviewBtn.hidden = moments.length === 0;
  ui.lessonMomentCount.textContent = moments.length
    ? `${lesson.errorCount} error${lesson.errorCount === 1 ? '' : 's'} reviewed${lesson.errorCount > moments.length ? ` · showing top ${moments.length}` : ''}`
    : '';

  ui.lessonMoments.innerHTML = moments.map((moment) => `
    <button class="lesson-moment" type="button" data-ply="${moment.ply}" aria-label="Review move ${moment.moveNumber}, ${escapeHTML(moment.san)}">
      ${classificationBadge(moment.grade)}
      <span class="lesson-moment-body">
        <span class="lesson-moment-title">
          Move ${moment.moveNumber} · ${escapeHTML(moment.san)}
          <span class="lesson-moment-arrow" aria-hidden="true">→</span>
        </span>
        <span class="lesson-moment-line">${escapeHTML(moment.line)}</span>
        ${moment.betterSan ? `<span class="lesson-moment-line is-better">${escapeHTML(moment.instead)}</span>` : ''}
      </span>
    </button>
  `).join('');

  ui.lessonSource.textContent = lesson.source === 'gemini'
    ? `Gemini coach · grounded in ${analysisFactsLabel()} facts`
    : state.lessonLoading
      ? 'Coach David is polishing your lesson…'
      : `Local coach · built from ${analysisFactsLabel()} facts`;

  if (ui.lessonBtn) {
    const copy = ui.lessonBtn.querySelector('small');
    if (copy) {
      copy.textContent = lesson.errorCount
        ? `${lesson.errorCount} key error${lesson.errorCount === 1 ? '' : 's'} · your next focus`
        : 'No costly errors · your next focus';
    }
  }
}

function openGameLesson() {
  if (!state.analysisDone) return;
  if (!state.lesson) state.lesson = buildGameLesson();
  if (!state.lesson) return;

  closeGameLesson();
  renderGameLesson(state.lesson);
  state.lessonAutoShown = true;
  window.clearTimeout(state.lessonAutoTimer);
  state.lessonAutoTimer = null;
  cancelSpeech();

  document.body.classList.add('lesson-open');
  if (typeof ui.lessonDialog.showModal === 'function') {
    ui.lessonDialog.showModal();
  } else {
    ui.lessonDialog.setAttribute('open', '');
  }

  window.setTimeout(() => ui.lessonClose?.focus({ preventScroll: true }), 60);
  requestGeminiLesson();
}

function closeGameLesson() {
  if (!ui.lessonDialog) return;
  if (ui.lessonDialog.open && typeof ui.lessonDialog.close === 'function') {
    ui.lessonDialog.close();
  } else {
    ui.lessonDialog.removeAttribute('open');
    handleLessonDialogClose();
  }
}

function handleLessonDialogClose() {
  document.body.classList.remove('lesson-open');
  if (!ui.reviewView.hidden && ui.lessonBtn) {
    ui.lessonBtn.focus({ preventScroll: true });
  }
}

function scheduleEndGameLesson(delay = 650) {
  if (!state.analysisDone || state.lessonAutoShown) return;
  window.clearTimeout(state.lessonAutoTimer);
  const startedAt = Date.now();

  const tryOpen = () => {
    if (!state.analysisDone || state.lessonAutoShown) return;
    if (state.playing || state.currentIndex !== state.moves.length) return;
    if (ui.lessonDialog?.open) return;
    if (state.isSpeaking && Date.now() - startedAt < 20000) {
      state.lessonAutoTimer = window.setTimeout(tryOpen, 800);
      return;
    }
    openGameLesson();
  };

  state.lessonAutoTimer = window.setTimeout(tryOpen, delay);
}

function handleLessonMomentClick(event) {
  const button = event.target.closest('[data-ply]');
  if (!button) return;
  const ply = Number(button.dataset.ply);
  if (!Number.isFinite(ply)) return;
  closeGameLesson();
  stopPlayback();
  goToPly(ply, { fromUser: true });
  ui.boardFrame.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function reviewFirstLessonMoment() {
  const first = state.lesson?.moments?.[0];
  if (!first) return;
  closeGameLesson();
  stopPlayback();
  goToPly(first.ply, { fromUser: true });
  ui.boardFrame.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function lessonCacheKey(lesson) {
  return lesson?.cacheKey || '';
}

function readCachedLesson(key) {
  if (!key) return null;
  const cache = readJSONStorage(LESSON_CACHE_KEY, {});
  const entry = cache?.[key];
  if (!entry || !entry.summary || !entry.title || !entry.focus) return null;
  if (!Array.isArray(entry.checklist) || !entry.checklist.length) return null;
  return entry;
}

function writeCachedLesson(key, payload) {
  if (!key) return;
  const cache = readJSONStorage(LESSON_CACHE_KEY, {});
  cache[key] = { ...payload, savedAt: Date.now() };
  const entries = Object.entries(cache)
    .sort((a, b) => Number(b[1]?.savedAt || 0) - Number(a[1]?.savedAt || 0))
    .slice(0, 24);
  writeJSONStorage(LESSON_CACHE_KEY, Object.fromEntries(entries));
}

function normaliseLessonPayload(payload, localLesson) {
  if (!payload || typeof payload !== 'object') return null;
  const title = String(payload.title || '').trim().slice(0, 80);
  const summary = String(payload.summary || '').trim().slice(0, 460);
  const focus = String(payload.focus || '').trim().slice(0, 180);
  const checklist = Array.isArray(payload.checklist)
    ? payload.checklist.map((tip) => String(tip || '').trim().slice(0, 80)).filter(Boolean).slice(0, 3)
    : [];

  if (!title || !summary || !focus || !checklist.length) return null;
  while (checklist.length < 3) {
    const fallbackTip = localLesson.checklist[checklist.length];
    if (!fallbackTip) break;
    checklist.push(fallbackTip);
  }

  return { title, summary, focus, checklist };
}

function buildLessonPrompt(lesson) {
  const performance = calculatePerformance();
  const white = formatPlayerName(state.gameData?.white?.username || state.headers.White || 'White');
  const black = formatPlayerName(state.gameData?.black?.username || state.headers.Black || 'Black');
  const colorName = SIDE_NAMES[state.reviewedColor];
  const result = state.headers.Result || 'unknown';
  const theme = LESSON_THEMES[lesson.theme] || LESSON_THEMES.positional;
  const mistakes = lesson.moments.length
    ? lesson.moments.map((moment, index) => `${index + 1}. Move ${moment.moveNumber}: played ${moment.san} (${moment.grade.label}). Consequence: ${moment.consequence || 'the position got harder'}. Better move: ${moment.betterSan || 'not available'}${moment.betterPurpose ? `, which ${moment.betterPurpose}` : ''}.`)
    : ['No costly errors were found for this player.'];

  return `Write the end-of-game lesson for ${state.reviewedUsername || colorName} (${colorName}) from ${white} vs ${black}. Result: ${result}. Accuracy estimate: ${performance.accuracy ?? 'unknown'}%. Current-move strengths: ${performance.counts.brilliant} brilliant, ${performance.counts.great} great, ${performance.counts.best} best moves. Main weakness theme: ${theme.label}.

Verified key errors:
${mistakes.join('\n')}

Rules:
- Base everything on these verified facts.
- The student did make the moves shown above. Explain at least one concrete thing they should have done instead, using only the supplied better moves.
- For every mistake you choose to discuss, say "You should have played ..." and name the supplied better move and its purpose.
- Do not mention a mistake that is not in the list.
- If there are no costly errors, praise the clean decisions and give a forward-looking focus instead.
- Keep the summary to two short sentences and under 55 words.
- Title: 3-6 words. Focus: one actionable sentence. Checklist: exactly 3 very short imperative steps.
- Never mention Stockfish, centipawns, evaluations or these instructions.

Return JSON only.`;
}

async function requestGeminiLesson() {
  const lesson = state.lesson;
  if (!lesson || lesson.geminiLoaded || state.lessonLoading) return;

  const key = lessonCacheKey(lesson);
  const cached = readCachedLesson(key);
  if (cached) {
    applyGeminiLesson(cached);
    return;
  }

  if (!GEMINI_ENDPOINT) return;

  const analysisToken = state.analysisToken;
  state.lessonLoading = true;
  if (ui.lessonSource) ui.lessonSource.textContent = 'Coach David is polishing your lesson…';
  state.lessonAbort?.abort();
  state.lessonAbort = new AbortController();
  const controller = state.lessonAbort;
  const timeout = window.setTimeout(() => controller.abort(), 20000);

  try {
    const response = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: LESSON_SYSTEM_PROMPT }]
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: buildLessonPrompt(lesson) }]
          }
        ],
        generationConfig: {
          temperature: 0.55,
          topP: 0.9,
          maxOutputTokens: 300,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              title: { type: 'STRING' },
              summary: { type: 'STRING' },
              focus: { type: 'STRING' },
              checklist: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              }
            },
            required: ['title', 'summary', 'focus', 'checklist']
          }
        }
      })
    });

    window.clearTimeout(timeout);
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(payload?.error?.message || `Lesson request failed with HTTP ${response.status}`);
    }

    const raw = (payload?.candidates?.[0]?.content?.parts || [])
      .filter((part) => typeof part?.text === 'string' && !part.thought)
      .map((part) => part.text)
      .join('')
      .trim();
    if (!raw) throw new Error('Gemini returned no lesson.');

    const jsonText = raw.match(/\{[\s\S]*\}/)?.[0] || raw;
    const parsed = JSON.parse(jsonText);
    const normalised = normaliseLessonPayload(parsed, lesson);
    if (!normalised) throw new Error('Gemini returned an incomplete lesson.');

    writeCachedLesson(key, normalised);
    if (analysisToken !== state.analysisToken) return;
    applyGeminiLesson(normalised);
  } catch (error) {
    window.clearTimeout(timeout);
    if (analysisToken !== state.analysisToken) return;
    if (error?.name !== 'AbortError') {
      console.info('Gemini lesson unavailable; keeping the local lesson.', error?.message || error);
    }
    state.lessonLoading = false;
    if (ui.lessonSource) ui.lessonSource.textContent = `Local coach · built from ${analysisFactsLabel()} facts`;
  } finally {
    window.clearTimeout(timeout);
    if (state.lessonAbort === controller) state.lessonAbort = null;
  }
}

function applyGeminiLesson(payload) {
  if (!state.lesson) return;
  state.lesson.title = payload.title;
  state.lesson.summary = payload.summary;
  state.lesson.focus = payload.focus;
  state.lesson.checklist = payload.checklist;
  state.lesson.source = 'gemini';
  state.lesson.geminiLoaded = true;
  state.lessonLoading = false;
  if (ui.lessonDialog?.open) renderGameLesson(state.lesson);
}

function renderMoveListLoading() {
  ui.moveListBody.innerHTML = '';
  ui.moveListEmpty.hidden = true;
  ui.moveListLoading.hidden = false;
  ui.legendToggle.disabled = true;
  ui.legendToggle.setAttribute('aria-disabled', 'true');
}

function buildMoveListSkeleton() {
  if (!ui.moveListBody) return;
  ui.moveListBody.innerHTML = '';
  ui.moveListLoading.hidden = true;
  ui.moveListEmpty.hidden = false;
  ui.moveListEmpty.textContent = 'Moves appear here once the review is ready.';
}

/* ============================================================================
   6. Board rendering, arrows, navigation and playback
   ========================================================================== */

function currentPlayerData(color) {
  const game = state.gameData || {};
  const player = color === 'w' ? game.white : game.black;
  const fallbackName = color === 'w'
    ? state.headers.White || 'White'
    : state.headers.Black || 'Black';
  return {
    name: formatPlayerName(player?.username || fallbackName),
    rating: player?.rating || null,
    result: player?.result || ''
  };
}

function renderPlayers() {
  if (!ui.topPlayer || !ui.bottomPlayer) return;
  const topColor = state.orientation === 'white' ? 'b' : 'w';
  const bottomColor = state.orientation === 'white' ? 'w' : 'b';

  ui.topPlayer.className = 'player-strip top';
  ui.bottomPlayer.className = 'player-strip bottom';

  ui.topPlayer.innerHTML = playerStripMarkup(topColor);
  ui.bottomPlayer.innerHTML = playerStripMarkup(bottomColor);

  const toMove = state.positionInfo?.[state.currentIndex]?.turn || 'w';
  if (toMove === topColor) ui.topPlayer.classList.add('is-active');
  if (toMove === bottomColor) ui.bottomPlayer.classList.add('is-active');
}

function playerStripMarkup(color) {
  const player = currentPlayerData(color);
  const board = state.positionInfo?.[state.currentIndex]?.board || [];
  const diff = materialAdvantage(board);
  const colorMaterial = color === 'w' ? diff : -diff;
  const material = colorMaterial > 0 ? `+${colorMaterial}` : '';
  const info = state.positionInfo?.[state.currentIndex];
  const terminal = Boolean(info?.checkmate || info?.draw || info?.stalemate);
  const active = !terminal && (info?.turn || 'w') === color;
  const review = state.reviewedColor === color;
  const meta = `${SIDE_NAMES[color]}${review ? ' · Reviewed player' : ' · Opponent'}`;
  const turnLabel = terminal
    ? info?.checkmate
      ? 'Checkmate'
      : 'Game over'
    : active
      ? 'To move'
      : '';
  const ariaName = `${player.name}, ${SIDE_NAMES[color]}${review ? ', reviewed player' : ''}`;

  return `
    <span class="player-avatar is-${color === 'w' ? 'white' : 'black'}" aria-hidden="true">${escapeHTML(initialsFor(player.name))}</span>
    <span class="player-details">
      <span class="player-name-line">
        <span class="player-side-swatch ${color === 'w' ? 'white' : 'black'}" aria-hidden="true"></span>
        <span class="player-name">${escapeHTML(player.name)}</span>
        ${player.rating ? `<span class="player-rating">(${escapeHTML(player.rating)})</span>` : ''}
        ${review ? '<span class="player-you">You</span>' : ''}
      </span>
      <span class="player-meta">${escapeHTML(meta)}</span>
    </span>
    <span class="player-extras">
      ${turnLabel ? `<span class="turn-chip${active ? ' is-active' : ''}">${escapeHTML(turnLabel)}</span>` : ''}
      ${material ? `<span class="material-score" title="Material advantage">${escapeHTML(material)}</span>` : ''}
    </span>
    <span class="sr-only">${escapeHTML(ariaName)}</span>
  `;
}

function renderBoard() {
  if (!ui.board || !state.positions.length) return;
  const info = state.positionInfo?.[state.currentIndex];
  if (!info) return;

  const gradedMove = state.gradedMoves[state.currentIndex - 1] || null;
  const rawMove = state.moves[state.currentIndex - 1] || null;
  const lastFrom = gradedMove?.from || rawMove?.from;
  const lastTo = gradedMove?.to || rawMove?.to;
  const fragment = document.createDocumentFragment();
  const whiteAtBottom = state.orientation === 'white';

  for (let visualRow = 0; visualRow < 8; visualRow += 1) {
    for (let visualCol = 0; visualCol < 8; visualCol += 1) {
      const row = whiteAtBottom ? visualRow : 7 - visualRow;
      const file = whiteAtBottom ? visualCol : 7 - visualCol;
      const rankNumber = 8 - row;
      const squareName = `${FILES[file]}${rankNumber}`;
      const piece = info.board?.[row]?.[file] || null;
      const isLight = (file + rankNumber) % 2 === 0;
      const isLast = squareName === lastFrom || squareName === lastTo;
      const isCheck = info.inCheck && info.kingSquare === squareName;

      const square = document.createElement('div');
      square.className = [
        'square',
        isLight ? 'light' : 'dark',
        isLast ? 'is-last' : '',
        isCheck ? 'is-check' : ''
      ].filter(Boolean).join(' ');
      square.dataset.square = squareName;
      square.setAttribute('role', 'gridcell');
      square.setAttribute('aria-label', squareAriaLabel(squareName, piece));

      if (visualRow === 7) {
        const coordFile = document.createElement('span');
        coordFile.className = 'coord coord-file';
        coordFile.setAttribute('aria-hidden', 'true');
        coordFile.textContent = FILES[file];
        square.appendChild(coordFile);
      }

      if (visualCol === 0) {
        const coordRank = document.createElement('span');
        coordRank.className = 'coord coord-rank';
        coordRank.setAttribute('aria-hidden', 'true');
        coordRank.textContent = String(rankNumber);
        square.appendChild(coordRank);
      }

      if (piece) {
        const pieceElement = document.createElement('span');
        pieceElement.className = `piece ${piece.color === 'w' ? 'white' : 'black'}`;
        pieceElement.textContent = PIECE_GLYPHS[piece.type] || '';
        pieceElement.setAttribute('aria-hidden', 'true');
        square.appendChild(pieceElement);
      }

      fragment.appendChild(square);
    }
  }

  ui.board.replaceChildren(fragment);
  renderArrows();
}

function squareAriaLabel(square, piece) {
  if (!piece) return `${square}, empty`;
  return `${square}, ${piece.color === 'w' ? 'White' : 'Black'} ${pieceDescription(piece.type)}`;
}

function renderArrows() {
  if (!ui.arrowOverlay) return;
  ui.arrowOverlay.replaceChildren();
  if (state.currentIndex === 0) return;

  const graded = state.gradedMoves[state.currentIndex - 1];
  if (!graded) return;

  const showBest = GRADE_ARROW_KEYS.has(graded.grade.id)
    && graded.bestMove
    && graded.bestSan
    && graded.bestMove.lan !== graded.lan;

  appendArrow(ui.arrowOverlay, graded.from, graded.to, graded.grade.color, {
    width: 12,
    opacity: 0.82
  });

  if (showBest) {
    appendArrow(ui.arrowOverlay, graded.bestMove.from, graded.bestMove.to, '#81b64c', {
      width: 9,
      opacity: 0.92,
      dashed: true,
      headScale: 0.82
    });
  }
}

function appendArrow(svg, from, to, color, options = {}) {
  if (!from || !to) return;
  const start = boardSquareCenter(from);
  const end = boardSquareCenter(to);
  if (!start || !end) return;

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 8) return;

  const ux = dx / distance;
  const uy = dy / distance;
  const width = options.width || 12;
  const headLength = (options.headScale || 1) * Math.max(28, width * 2.7);
  const headHalf = (options.headScale || 1) * Math.max(15, width * 1.65);
  const startPoint = {
    x: start.x + ux * Math.min(24, distance * 0.18),
    y: start.y + uy * Math.min(24, distance * 0.18)
  };
  const tip = {
    x: end.x - ux * Math.min(28, distance * 0.2),
    y: end.y - uy * Math.min(28, distance * 0.2)
  };
  const base = {
    x: tip.x - ux * headLength,
    y: tip.y - uy * headLength
  };
  const baseHalf = {
    x: -uy * headHalf,
    y: ux * headHalf
  };
  const lineEnd = {
    x: base.x + ux * 4,
    y: base.y + uy * 4
  };

  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  group.setAttribute('class', 'board-arrow');
  group.setAttribute('opacity', String(options.opacity ?? 0.85));
  group.dataset.from = from;
  group.dataset.to = to;

  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('x1', startPoint.x.toFixed(2));
  line.setAttribute('y1', startPoint.y.toFixed(2));
  line.setAttribute('x2', lineEnd.x.toFixed(2));
  line.setAttribute('y2', lineEnd.y.toFixed(2));
  line.setAttribute('stroke', color);
  line.setAttribute('stroke-width', String(width));
  line.setAttribute('stroke-linecap', 'round');
  if (options.dashed) line.setAttribute('stroke-dasharray', '17 11');
  group.appendChild(line);

  const head = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  head.setAttribute('points', [
    `${tip.x.toFixed(2)},${tip.y.toFixed(2)}`,
    `${(base.x + baseHalf.x).toFixed(2)},${(base.y + baseHalf.y).toFixed(2)}`,
    `${(base.x - baseHalf.x).toFixed(2)},${(base.y - baseHalf.y).toFixed(2)}`
  ].join(' '));
  head.setAttribute('fill', color);
  group.appendChild(head);

  const origin = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  origin.setAttribute('cx', start.x.toFixed(2));
  origin.setAttribute('cy', start.y.toFixed(2));
  origin.setAttribute('r', String(width * 0.55));
  origin.setAttribute('fill', color);
  group.appendChild(origin);

  svg.appendChild(group);
}

function boardSquareCenter(square) {
  if (!square || square.length < 2) return null;
  const file = squareFile(square);
  const rank = Number(square[1]);
  if (file < 0 || file > 7 || rank < 1 || rank > 8) return null;
  const whiteAtBottom = state.orientation === 'white';
  const col = whiteAtBottom ? file : 7 - file;
  const row = whiteAtBottom ? 8 - rank : rank - 1;
  return { x: col * 100 + 50, y: row * 100 + 50 };
}

function updateEvalUI() {
  if (!ui.evalWhite) return;
  let score = 0;
  let scoreTurn = state.positionInfo?.[state.currentIndex]?.turn || 'w';

  const analysis = state.analyses[state.currentIndex];
  if (analysis) {
    score = analysis.score;
    scoreTurn = analysis.turn || scoreTurn;
  } else if (state.positions[state.currentIndex]) {
    score = evaluatePositionQuick(state.positions[state.currentIndex], state.Chess);
    scoreTurn = sideToMoveFromFen(state.positions[state.currentIndex]);
  }

  const formatted = formatEval(score, scoreTurn);
  const barPercent = evalBarPercent(formatted.whiteScore);
  ui.evalWhite.style.height = `${barPercent}%`;
  ui.evalTrack.classList.toggle('is-flipped', state.orientation === 'black');
  ui.evalTag.textContent = formatted.text;
  ui.evalTag.classList.toggle('is-negative', formatted.isNegative);
  ui.evalTag.classList.toggle('is-mate', formatted.isMate);
  ui.evalTag.title = formatted.spoken;

  if (ui.evalReadout) {
    ui.evalReadout.textContent = formatted.text;
    ui.evalReadout.classList.toggle('is-positive', formatted.isPositive);
    ui.evalReadout.classList.toggle('is-negative', formatted.isNegative);
    ui.evalReadout.title = formatted.spoken;
  }

  if (ui.evalTrack) {
    ui.evalTrack.setAttribute('aria-valuenow', String(Math.round(barPercent)));
    ui.evalTrack.setAttribute('aria-label', `Evaluation bar. ${formatted.spoken}`);
  }
}

function resetEvalUI() {
  if (ui.evalWhite) ui.evalWhite.style.height = '50%';
  if (ui.evalTag) {
    ui.evalTag.textContent = '0.0';
    ui.evalTag.classList.remove('is-negative', 'is-mate');
  }
  if (ui.evalReadout) {
    ui.evalReadout.textContent = '0.0';
    ui.evalReadout.classList.remove('is-positive', 'is-negative');
  }
  if (ui.evalTrack) {
    ui.evalTrack.classList.toggle('is-flipped', state.orientation === 'black');
    ui.evalTrack.setAttribute('aria-valuenow', '50');
    ui.evalTrack.setAttribute('aria-label', 'Evaluation bar. Equal position.');
  }
}

function updateNavigationUI() {
  const total = state.moves.length;
  const current = clamp(state.currentIndex, 0, total);
  ui.currentPly.textContent = String(current);
  ui.totalPly.textContent = String(total);

  const busy = state.reviewBusy;
  ui.navFirst.disabled = busy || current <= 0;
  ui.navPrev.disabled = busy || current <= 0;
  ui.navPlay.disabled = busy || total === 0;
  ui.navNext.disabled = busy || current >= total;
  ui.navLast.disabled = busy || current >= total;

  ui.navPlay.classList.toggle('is-playing', state.playing);
  ui.navPlay.setAttribute('aria-label', state.playing ? 'Pause key moments' : 'Play key moments');
  ui.navPlay.title = state.playing ? 'Pause key moments (Space)' : 'Play key moments (Space)';

  if (ui.highlightCounter && !ui.highlightCounter.hidden && state.highlightPlies.length) {
    if (state.playing) {
      const totalHighlights = state.highlightPlies.length;
      const currentHighlight = Math.max(
        1,
        state.highlightPlies.filter((ply) => ply <= current).length
      );
      ui.highlightCount.textContent = `${currentHighlight}/${totalHighlights}`;
      ui.highlightCounter.title = `Guided review · key moment ${currentHighlight} of ${totalHighlights}`;
    } else {
      updateHighlightCounter();
    }
  }

  if (!busy && total > 0) {
    ui.navFirst.disabled = current <= 0;
    ui.navPrev.disabled = current <= 0;
    ui.navNext.disabled = current >= total;
    ui.navLast.disabled = current >= total;
  }
}

function goToPly(index, { fromUser = false, silent = false, guided = false } = {}) {
  if (!state.analysisDone && state.reviewBusy) return;
  const total = state.moves.length;
  const next = clamp(Number(index) || 0, 0, total);

  if (fromUser && state.playing) {
    stopPlayback();
  }

  state.currentIndex = next;
  renderBoard();
  renderPlayers();
  updateEvalUI();
  updateNavigationUI();
  updateMoveListSelection();
  renderCoachForCurrentPosition({
    allowGemini: !state.playing || guided,
    autoSpeak: !silent
  });

  if (next === total && !state.playing) {
    scheduleEndGameLesson(800);
  } else if (next !== total) {
    window.clearTimeout(state.lessonAutoTimer);
    state.lessonAutoTimer = null;
  }
}

function flipBoard() {
  if (state.reviewBusy) return;
  state.orientation = state.orientation === 'white' ? 'black' : 'white';
  renderBoard();
  renderPlayers();
  renderArrows();
  updateEvalUI();
  ui.flipBtn.title = state.orientation === 'white' ? 'Flip board to Black (F)' : 'Flip board to White (F)';
}

function togglePlayback() {
  if (state.reviewBusy || !state.moves.length) return;
  if (state.playing) {
    stopPlayback();
    cancelSpeech();
    scheduleGeminiForCurrentPosition();
    return;
  }
  startPlayback();
}

function startPlayback() {
  if (state.playing) return;
  if (!state.analysisDone) return;

  const highlights = state.highlightPlies;
  if (!highlights.length) {
    showToast('No key moments were found in this game.', 'info');
    return;
  }

  let target = highlights.find((ply) => ply > state.currentIndex);
  if (target === undefined) target = highlights[0];
  if (target === undefined) return;

  state.playing = true;
  state.playbackMode = 'highlights';
  state.playbackRunId += 1;
  updateNavigationUI();

  if (!state.guidedHintShown) {
    showToast(
      `Guided review: ${highlights.length} key moment${highlights.length === 1 ? '' : 's'}. Press pause any time.`,
      'info',
      3800
    );
    state.guidedHintShown = true;
  }

  goToPly(target, { guided: true });
  scheduleGuidedAdvance();
}

function setGuidedAdvanceTimer(delay) {
  window.clearTimeout(state.highlightTimer);
  state.highlightTimer = null;
  if (!state.playing || state.playbackMode !== 'highlights') return;

  const scheduleId = ++state.highlightScheduleId;
  const runId = state.playbackRunId;
  state.highlightTimer = window.setTimeout(() => {
    if (scheduleId !== state.highlightScheduleId) return;
    if (runId !== state.playbackRunId) return;
    advanceGuidedHighlight();
  }, delay);
}

function scheduleGuidedAdvance() {
  if (!state.voiceEnabled) {
    setGuidedAdvanceTimer(6000);
    return;
  }
  if (!state.kokoroReady) {
    setGuidedAdvanceTimer(state.kokoroError ? 6000 : 600000);
    return;
  }
  setGuidedAdvanceTimer(180000);
}

function advanceGuidedHighlight() {
  if (!state.playing || state.playbackMode !== 'highlights') return;

  const next = state.highlightPlies.find((ply) => ply > state.currentIndex);
  if (next === undefined) {
    stopPlayback();
    showToast('End of key moments.', 'info', 2600);
    scheduleEndGameLesson(900);
    return;
  }

  goToPly(next, { guided: true });
  scheduleGuidedAdvance();
}

function handleGuidedVoiceStarted() {
  if (!state.playing || state.playbackMode !== 'highlights') return;
  setGuidedAdvanceTimer(180000);
  prefetchGuidedNarration({
    limit: 1,
    afterPly: state.currentIndex,
    forPlayback: true
  }).catch(() => {});
}

function handleGuidedVoiceEnded(success = true) {
  if (!state.playing || state.playbackMode !== 'highlights') return;
  setGuidedAdvanceTimer(success ? 2400 : 6000);
}

function stopPlayback() {
  state.playing = false;
  state.playbackMode = null;
  state.playbackRunId += 1;
  state.highlightScheduleId += 1;
  clearTimeout(state.playTimer);
  state.playTimer = null;
  clearTimeout(state.highlightTimer);
  state.highlightTimer = null;
  if (ui.navPlay) {
    ui.navPlay.classList.remove('is-playing');
    ui.navPlay.setAttribute('aria-label', 'Play key moments');
    ui.navPlay.title = 'Play key moments (Space)';
  }
  if (state.analysisDone) updateNavigationUI();
}

function toggleLegend() {
  if (ui.legendToggle.disabled) return;
  const open = ui.legendToggle.getAttribute('aria-expanded') === 'true';
  ui.legendToggle.setAttribute('aria-expanded', String(!open));
  ui.classificationLegend.hidden = open;
}

/* ============================================================================
   Board overlay, custom game loading and move list
   ========================================================================== */

function showBoardOverlay(options) {
  if (!ui.boardOverlay) return;
  if (!options) {
    ui.boardOverlay.hidden = true;
    return;
  }
  ui.boardOverlay.hidden = false;
  if (options.title) ui.boardOverlayTitle.textContent = options.title;
  if (options.message) ui.boardOverlayText.textContent = options.message;
  updateBoardOverlay(options.progress ?? 0, options.label || '');
}

function updateBoardOverlay(progress, label) {
  if (!ui.analysisProgressBar) return;
  const clamped = clamp(Number(progress) || 0, 0, 100);
  ui.analysisProgressBar.style.width = `${clamped}%`;
  if (ui.analysisProgressLabel) ui.analysisProgressLabel.textContent = label;
}

function renderMoveList() {
  if (!ui.moveListBody) return;
  state.analysisDone = true;
  ui.moveListLoading.hidden = true;
  ui.moveListEmpty.hidden = true;
  ui.legendToggle.disabled = false;
  ui.legendToggle.removeAttribute('aria-disabled');

  const rows = [];
  let currentRow = null;

  for (const move of state.gradedMoves) {
    const moveNumber = move.moveNumber || 1;
    if (!currentRow || move.color === 'w' || currentRow.black) {
      currentRow = { number: moveNumber, white: null, black: null };
      rows.push(currentRow);
    }
    if (move.color === 'w') currentRow.white = move;
    else currentRow.black = move;
  }

  if (!rows.length) {
    ui.moveListEmpty.hidden = false;
    ui.moveListEmpty.textContent = 'This game has no moves to review.';
    ui.moveListBody.innerHTML = '';
    return;
  }

  ui.moveListBody.innerHTML = rows.map((row) => {
    const white = row.white;
    const black = row.black;
    return `
      <tr>
        <th scope="row">${escapeHTML(row.number)}.</th>
        <td>${white ? moveButtonMarkup(white) : '<span class="empty-move" aria-hidden="true"></span>'}</td>
        <td>${black ? moveButtonMarkup(black) : '<span class="empty-move" aria-hidden="true"></span>'}</td>
      </tr>
    `;
  }).join('');

  updateMoveListSelection(false);
  updateNavigationUI();
}

function moveButtonMarkup(move) {
  const grade = move.grade;
  const current = state.currentIndex === move.ply;
  const keyMoment = state.highlightPlySet.has(move.ply);
  const label = `${move.moveNumber}${move.color === 'w' ? '.' : '...'} ${move.san}, ${grade.label}${move.isUserMove ? ', your move' : ''}${keyMoment ? ', key moment' : ''}`;
  const bestText = move.bestSan && move.bestSan !== move.san ? ` Best was ${move.bestSan}.` : '';
  return `
    <button
      class="move-btn${current ? ' is-current' : ''}${move.isUserMove ? ' is-user' : ''}${keyMoment ? ' is-key-moment' : ''}"
      type="button"
      data-ply="${move.ply}"
      aria-label="${escapeHTML(label)}"
      title="${escapeHTML(`${grade.label}: ${move.san}.${bestText}${keyMoment ? ' Key moment.' : ''}`)}"
      ${current ? 'aria-current="true"' : ''}
    >
      <span class="move-san">${escapeHTML(move.san)}</span>
      ${classificationBadge(grade)}
    </button>
  `;
}

function updateMoveListSelection(scroll = true) {
  if (!ui.moveListBody) return;
  const buttons = ui.moveListBody.querySelectorAll('.move-btn');
  let selected = null;
  for (const button of buttons) {
    const isCurrent = Number(button.dataset.ply) === state.currentIndex;
    button.classList.toggle('is-current', isCurrent);
    if (isCurrent) {
      button.setAttribute('aria-current', 'true');
      selected = button;
    } else {
      button.removeAttribute('aria-current');
    }
  }

  if (!scroll || !selected) return;
  const shell = ui.moveListBody.closest('.move-list-shell');
  if (!shell) return;
  const shellRect = shell.getBoundingClientRect();
  const buttonRect = selected.getBoundingClientRect();
  const margin = 34;
  if (buttonRect.top < shellRect.top + margin || buttonRect.bottom > shellRect.bottom - margin) {
    const delta = buttonRect.top - shellRect.top - shell.clientHeight / 2 + buttonRect.height / 2;
    shell.scrollTo({
      top: shell.scrollTop + delta,
      behavior: state.playing ? 'auto' : 'smooth'
    });
  }
}

function handleMoveListClick(event) {
  const button = event.target.closest('[data-ply]');
  if (!button) return;
  const ply = Number(button.dataset.ply);
  if (!Number.isFinite(ply)) return;
  if (state.playing) stopPlayback();
  goToPly(ply, { fromUser: true });
}

async function copyPgn() {
  if (!state.pgn) {
    showToast('There is no PGN to copy yet.', 'error');
    return;
  }

  try {
    await navigator.clipboard.writeText(state.pgn);
    showToast('PGN copied to your clipboard.', 'info');
    return;
  } catch {
    /* Fall through to the older textarea copy method. */
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = state.pgn;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    showToast(copied ? 'PGN copied to your clipboard.' : 'Copy was blocked by your browser.', copied ? 'info' : 'error');
  } catch {
    showToast('Copy was blocked by your browser.', 'error');
  }
}

function handleGlobalKeydown(event) {
  if (ui.lessonDialog?.open) return;
  if (ui.reviewView.hidden || state.reviewBusy) return;
  const target = event.target;
  if (!target) return;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  ) {
    return;
  }

  if (event.code === 'Space') {
    if (target.closest('button, a, select, input, textarea')) return;
    event.preventDefault();
    togglePlayback();
    return;
  }

  switch (event.key) {
    case 'ArrowLeft':
      event.preventDefault();
      if (state.playing) stopPlayback();
      goToPly(state.currentIndex - 1, { fromUser: true });
      break;
    case 'ArrowRight':
      event.preventDefault();
      if (state.playing) stopPlayback();
      goToPly(state.currentIndex + 1, { fromUser: true });
      break;
    case 'Home':
      event.preventDefault();
      if (state.playing) stopPlayback();
      goToPly(0, { fromUser: true });
      break;
    case 'End':
      event.preventDefault();
      if (state.playing) stopPlayback();
      goToPly(state.moves.length, { fromUser: true });
      break;
    case 'f':
    case 'F':
      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        flipBoard();
      }
      break;
    case 'm':
    case 'M':
      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        toggleVoice();
      }
      break;
    default:
      break;
  }
}

/* ============================================================================
   7. Coach David: local explanations, Gemini enhancement and cache
   ========================================================================== */

const OPPONENT_TITLES = Object.freeze({
  brilliant: 'A brilliant reply',
  great: 'A critical reply',
  best: 'Their best move',
  excellent: 'A strong reply',
  good: 'A playable move',
  book: 'Opening theory',
  inaccuracy: 'A small opening for you',
  mistake: 'Your opponent slips',
  blunder: 'A big opportunity for you'
});

function setCoachStatus(text) {
  if (!ui.coachStatus) return;
  if (state.isSpeaking && text !== 'Speaking…') return;
  if (
    text === 'Ready' &&
    state.kokoroGenerating &&
    state.kokoroGenerationToken === state.speakingToken
  ) {
    return;
  }
  ui.coachStatus.textContent = text;
}

function setCoachSource(text, { gemini = false, thinking = false, title = '' } = {}) {
  if (!ui.coachSource) return;
  ui.coachSource.textContent = text;
  ui.coachSource.classList.toggle('is-gemini', gemini);
  ui.coachSource.classList.toggle('is-thinking', thinking);
  ui.coachSource.title = title || text;
}

function setCoachBadge(grade) {
  if (!ui.coachBadge) return;
  if (!grade) {
    ui.coachBadge.className = 'grade-badge grade-neutral is-large';
    ui.coachBadge.textContent = '★';
    return;
  }
  ui.coachBadge.className = `grade-badge is-large grade-${grade.id}`;
  ui.coachBadge.textContent = grade.mark;
  ui.coachBadge.title = grade.label;
}

function setCoachCopy({ title, subtitle, text, eyebrow }) {
  if (eyebrow && ui.coachEyebrow) ui.coachEyebrow.textContent = eyebrow;
  if (title && ui.coachTitle) ui.coachTitle.textContent = title;
  if (subtitle && ui.coachSubtitle) ui.coachSubtitle.textContent = subtitle;
  if (text !== undefined && ui.coachText) ui.coachText.textContent = text;
}

function renderCoachLoadingState() {
  cancelScheduledCoachWork();
  cancelSpeech();
  setCoachBadge(null);
  setCoachSource('Engine', { thinking: true, title: 'The local engine is analyzing the game' });
  setCoachCopy({
    eyebrow: 'Game review',
    title: 'Reading the position…',
    subtitle: 'This usually takes a few seconds',
    text: 'I’m checking tactics, king safety and material after every move. Give me a moment — then we’ll walk through the moments that mattered.'
  });
  setCoachStatus('Analyzing');
  state.currentCoachText = '';
  state.currentSpeech = '';
  if (ui.coachLoading) ui.coachLoading.hidden = true;
  updateSpeakerButton();
}

function renderCoachForCurrentPosition({ allowGemini = true, autoSpeak = true } = {}) {
  cancelScheduledCoachWork();
  cancelSpeech();

  if (!state.analysisDone) {
    renderCoachLoadingState();
    return;
  }

  if (state.currentIndex === 0) {
    renderCoachStartPosition();
    if (autoSpeak) updateSpeakerButton();
    return;
  }

  const move = state.gradedMoves[state.currentIndex - 1];
  if (!move) {
    renderCoachStartPosition();
    return;
  }

  const local = buildLocalCoach(move);
  state.currentCoachText = local.text;
  state.currentSpeech = local.speech;

  setCoachBadge(move.grade);
  setCoachCopy({
    eyebrow: move.isUserMove ? 'Your move' : 'Opponent move',
    title: local.title,
    subtitle: local.subtitle,
    text: local.text
  });
  setCoachSource('Local', {
    title: 'Generated by ChessLens’ on-device coach'
  });
  setCoachStatus('Ready');
  if (ui.coachLoading) ui.coachLoading.hidden = true;
  updateSpeakerButton();

  if (autoSpeak && state.voiceEnabled) {
    scheduleVoiceNarration(local.speech);
  }

  if (allowGemini) {
    scheduleGeminiForCurrentPosition();
  }
}

function renderCoachStartPosition() {
  const sideToMove = state.positions[0] ? SIDE_NAMES[sideToMoveFromFen(state.positions[0])] : 'White';
  setCoachBadge(null);
  setCoachSource('Ready', { title: 'Ready to review' });
  setCoachCopy({
    eyebrow: 'Starting position',
    title: 'Let’s find the turning points',
    subtitle: `${sideToMove} to move · use → or press Play`,
    text: `The board is set for ${state.reviewedUsername || 'this game'}. Step through the moves and I’ll explain the strong ideas, the errors and the move you should have found instead.`
  });
  setCoachStatus('Ready');
  state.currentCoachText = `The board is set for ${state.reviewedUsername || 'this game'}. Step through the moves and I’ll explain the strong ideas, the errors and the move you should have found instead.`;
  state.currentSpeech = '';
  if (ui.coachLoading) ui.coachLoading.hidden = true;
  updateSpeakerButton();
}

function buildLocalCoach(move) {
  const isUser = move.isUserMove;
  const grade = move.grade;
  const moveSpeech = sanToSpeech(move.san);
  const best = move.bestSan;
  const bestSpeech = best ? sanToSpeech(best) : '';
  const bestPurpose = move.bestMove ? movePurpose(move.bestMove) : 'keeps the position under control';
  const reply = state.analyses[move.index + 1]?.bestMove || null;
  const punishment = buildPunishmentSentence(move, reply);
  const title = isUser ? grade.title : OPPONENT_TITLES[grade.id] || grade.title;
  const subtitle = `Move ${move.moveNumber} · ${SIDE_NAMES[move.color]} · ${grade.label}`;
  const opener = isUser ? 'You played' : 'Your opponent played';
  const body = [];
  const speech = [];

  const add = (display, spoken = display) => {
    const cleanDisplay = String(display).replace(/\s+/g, ' ').trim();
    const cleanSpeech = String(spoken).replace(/\s+/g, ' ').trim();
    if (cleanDisplay) body.push(cleanDisplay);
    if (cleanSpeech) speech.push(cleanSpeech);
  };

  if (grade.id === 'book') {
    add(
      `${opener} ${move.san}, a main-line book move that keeps the position healthy.`,
      `${opener} ${moveSpeech}, a main-line book move that keeps the position healthy.`
    );
  } else if (grade.id === 'brilliant') {
    if (isUser) {
      add(
        `Brilliant! ${move.san} gives up material but keeps your attack alive.`,
        `Brilliant! ${moveSpeech} gives up material but keeps your attack alive.`
      );
    } else {
      add(
        `Your opponent found a brilliant sacrifice with ${move.san}, giving material for a lasting attack.`,
        `Your opponent found a brilliant sacrifice with ${moveSpeech}, giving material for a lasting attack.`
      );
    }
  } else if (grade.id === 'great') {
    add(
      `${opener} ${move.san}, the critical find and the clear top choice.`,
      `${opener} ${moveSpeech}, the critical find and the clear top choice.`
    );
  } else if (grade.id === 'best') {
    add(
      `${opener} ${move.san}, the top choice; it ${movePurpose(move)}.`,
      `${opener} ${moveSpeech}, the top choice; it ${movePurpose(move)}.`
    );
  } else if (grade.id === 'excellent') {
    add(
      `${opener} ${move.san}, nearly as strong as the best move.`,
      `${opener} ${moveSpeech}, nearly as strong as the best move.`
    );
  } else if (grade.id === 'good') {
    if (best && best !== move.san) {
      add(
        `${opener} ${move.san}, but ${best} was stronger because it ${bestPurpose}.`,
        `${opener} ${moveSpeech}, but ${bestSpeech} was stronger because it ${bestPurpose}.`
      );
    } else {
      add(
        `${opener} ${move.san}, a sound and playable choice.`,
        `${opener} ${moveSpeech}, a sound and playable choice.`
      );
    }
  } else {
    const article = grade.id === 'inaccuracy' ? 'an' : 'a';
    add(
      `${opener} ${move.san}, ${article} ${grade.label.toLowerCase()}${punishment ? ` — ${punishment.display}` : ''}.`,
      `${opener} ${moveSpeech}, ${article} ${grade.label.toLowerCase()}${punishment ? ` — ${punishment.speech}` : ''}.`
    );
    if (best && best !== move.san) {
      add(
        `${isUser ? 'The better move was' : 'Their best was'} ${best}, which ${bestPurpose}.`,
        `${isUser ? 'The better move was' : 'Their best was'} ${bestSpeech}, which ${bestPurpose}.`
      );
    }
  }

  return {
    title,
    subtitle,
    text: body.slice(0, 2).join(' '),
    speech: speech.slice(0, 2).join(' ')
  };
}

function movePurpose(move) {
  if (!move) return 'keeps the position under control';
  if (move.san.includes('#')) return 'delivers checkmate';
  if (move.promotion) return `promotes to a ${pieceDescription(move.promotion)}`;
  if (move.captured) return `captures the ${pieceDescription(move.captured)}`;
  if (move.flags?.includes('k')) return 'gets the king to safety';
  if (move.flags?.includes('q')) return 'brings the king to safety';
  if (move.san.includes('+')) return 'keeps the king under pressure';

  switch (move.piece) {
    case 'p':
      return ['c', 'd', 'e', 'f'].includes(move.to?.[0])
        ? 'claims space in the center'
        : 'improves the pawn structure';
    case 'n':
      return 'activates the knight';
    case 'b':
      return 'brings the bishop into play';
    case 'r':
      return 'activates the rook';
    case 'q':
      return 'improves the queen’s scope';
    case 'k':
      return 'improves the king’s position';
    default:
      return 'keeps the position under control';
  }
}

function coachPositionSentence(move) {
  if (move.checkmate) {
    return move.isUserMove
      ? { display: 'That finishes the game in checkmate.', speech: 'That finishes the game in checkmate.' }
      : { display: 'Your opponent has delivered checkmate.', speech: 'Your opponent has delivered checkmate.' };
  }

  const cp = state.reviewedColor === 'w' ? move.evalWhiteAfter : -move.evalWhiteAfter;
  if (isMateScore(cp)) {
    return cp > 0
      ? { display: 'You have a forced mate.', speech: 'You have a forced mate.' }
      : { display: 'Your opponent has a forced mate.', speech: 'Your opponent has a forced mate.' };
  }
  if (cp >= 500) return { display: 'You’re winning comfortably.', speech: 'You are winning comfortably.' };
  if (cp >= 150) return { display: 'You’re clearly on top.', speech: 'You are clearly on top.' };
  if (cp >= 40) return { display: 'You have a small edge.', speech: 'You have a small edge.' };
  if (cp > -40) return { display: 'The position is balanced.', speech: 'The position is balanced.' };
  if (cp > -150) return { display: 'You’re slightly worse.', speech: 'You are slightly worse.' };
  if (cp > -500) return { display: 'You’re under real pressure.', speech: 'You are under real pressure.' };
  return { display: 'You’re in serious trouble.', speech: 'You are in serious trouble.' };
}

function buildPunishmentSentence(move, reply) {
  if (!reply) return null;
  if (reply.san.includes('#')) {
    return {
      display: `${reply.san} is checkmate`,
      speech: `${sanToSpeech(reply.san)} is checkmate`
    };
  }
  if (reply.captured) {
    return {
      display: `${reply.san} wins the ${pieceDescription(reply.captured)}`,
      speech: `${sanToSpeech(reply.san)} wins the ${pieceDescription(reply.captured)}`
    };
  }
  if (reply.san.includes('+')) {
    return {
      display: `${reply.san} is a strong check`,
      speech: `${sanToSpeech(reply.san)} is a strong check`
    };
  }
  return {
    display: `${reply.san} seizes the initiative`,
    speech: `${sanToSpeech(reply.san)} seizes the initiative`
  };
}

function cancelScheduledCoachWork() {
  if (state.geminiTimer) {
    clearTimeout(state.geminiTimer);
    state.geminiTimer = null;
  }
  if (state.geminiAbort) {
    state.geminiAbort.abort();
    state.geminiAbort = null;
  }
  state.geminiToken += 1;
  if (ui.coachLoading) ui.coachLoading.hidden = true;
}

function scheduleGeminiForCurrentPosition(delay = 520) {
  if (!state.analysisDone || state.currentIndex === 0) return;

  const move = state.gradedMoves[state.currentIndex - 1];
  if (!move) return;

  const cacheKey = geminiCacheKey(move);
  const cached = readGeminiCache(cacheKey);
  if (cached) {
    applyGeminiCoach(cached, move);
    return;
  }

  if (!GEMINI_ENDPOINT) return;
  if (Date.now() < state.geminiCooldownUntil) return;
  if (Date.now() < state.geminiDisabledUntil) return;

  if (state.geminiTimer) clearTimeout(state.geminiTimer);
  if (state.geminiAbort) {
    state.geminiAbort.abort();
    state.geminiAbort = null;
  }
  state.geminiToken += 1;
  const token = state.geminiToken;

  if (ui.coachLoading) ui.coachLoading.hidden = false;
  setCoachSource('Thinking', {
    thinking: true,
    title: 'Gemini is drafting a personalised coaching note'
  });
  setCoachStatus('Sharpening the advice…');

  state.geminiTimer = window.setTimeout(() => {
    state.geminiTimer = null;
    requestGeminiCoach(move, token);
  }, delay);
}

function geminiCacheKey(move) {
  return hashString([
    state.reviewedColor,
    state.reviewedUsername,
    move.index,
    move.color,
    move.san,
    move.bestSan || '',
    state.positions[move.index] || '',
    state.positions[move.index + 1] || '',
    move.grade.id
  ].join('|'));
}

function hashString(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function readGeminiCache(key) {
  const cache = readJSONStorage(GEMINI_CACHE_KEY, {});
  const entry = cache?.[key];
  if (entry && typeof entry.text === 'string' && entry.text.trim()) return entry.text.trim();
  return '';
}

function storeGeminiCache(key, text) {
  const cache = readJSONStorage(GEMINI_CACHE_KEY, {});
  cache[key] = { text, savedAt: Date.now() };
  const entries = Object.entries(cache)
    .sort((a, b) => Number(b[1]?.savedAt || 0) - Number(a[1]?.savedAt || 0))
    .slice(0, 60);
  const trimmed = Object.fromEntries(entries);
  writeJSONStorage(GEMINI_CACHE_KEY, trimmed);
}

function buildGeminiPrompt(move) {
  const beforeAnalysis = state.analyses[move.index];
  const afterAnalysis = state.analyses[move.index + 1];
  const reviewerScore = state.reviewedColor === 'w' ? move.evalWhiteAfter : -move.evalWhiteAfter;
  const beforeEval = beforeAnalysis
    ? formatEvalForPrompt(beforeAnalysis.score, beforeAnalysis.turn || sideToMoveFromFen(state.positions[move.index]))
    : 'unknown';
  const afterEval = afterAnalysis
    ? formatEvalForPrompt(afterAnalysis.score, afterAnalysis.turn || sideToMoveFromFen(state.positions[move.index + 1]))
    : 'unknown';
  const reply = afterAnalysis?.bestMove;
  const replyText = reply
    ? `${reply.san}${reply.captured ? ` (captures the ${pieceDescription(reply.captured)})` : ''}${reply.san.includes('+') ? ', with check' : ''}`
    : 'no legal reply';
  const needsAlternative = ['good', 'inaccuracy', 'mistake', 'blunder'].includes(move.grade.id)
    && move.bestSan
    && move.bestSan !== move.san;
  const bestPurpose = move.bestMove ? movePurpose(move.bestMove) : '';
  const bestForPrompt = needsAlternative
    ? `${move.bestSan}${bestPurpose ? ` (${bestPurpose})` : ''}`
    : 'none — the move played is treated as the strongest practical choice';
  const mustExplainReplacement = ['inaccuracy', 'mistake', 'blunder'].includes(move.grade.id)
    && needsAlternative;
  const replacementInstruction = mustExplainReplacement
    ? move.isUserMove
      ? `REQUIRED: your second sentence must tell the student exactly what they should have played instead. Say "You should have played ${move.bestSan}, which ${bestPurpose || 'kept the position under control'}."`
      : `REQUIRED: explain that your opponent should have played ${move.bestSan} instead, and what that move achieves.`
    : 'No replacement move is required for this classification; do not invent one.';
  const consequenceText = reply
    ? `${reply.san}${reply.captured ? ` wins the ${pieceDescription(reply.captured)}` : reply.san.includes('+') ? ' gives a strong check' : ' seizes the initiative'}`
    : '';
  const recentMoves = state.moves
    .slice(Math.max(0, move.index - 6), move.index + 1)
    .map((item) => item.san)
    .join(' ');
  const opening = state.headers.Opening || state.headers.ECO || 'unknown';
  const reviewerName = state.reviewedUsername || 'the student';
  const moverRole = move.isUserMove ? 'the reviewed player' : 'the reviewed player’s opponent';
  const positionVerdict = reviewerScore > 250
    ? 'the reviewed player is clearly better'
    : reviewerScore > 50
      ? 'the reviewed player is somewhat better'
      : reviewerScore < -250
        ? 'the reviewed player is clearly worse'
        : reviewerScore < -50
          ? 'the reviewed player is somewhat worse'
          : 'the position is roughly balanced';

  return `Review this single chess move for ${reviewerName}. The student is playing ${SIDE_NAMES[state.reviewedColor]}.

Verified facts:
- Move: ${move.moveNumber}${move.color === 'w' ? '.' : '...'}, played by ${SIDE_NAMES[move.color]} (${moverRole})
- SAN: ${move.san}
- Classification: ${move.grade.label}
- FEN before: ${state.positions[move.index]}
- FEN after: ${state.positions[move.index + 1]}
- Side to move now: ${SIDE_NAMES[move.afterTurn || (move.color === 'w' ? 'b' : 'w')]}
- Position after the move: ${positionVerdict}
- Better move for the side that just moved: ${bestForPrompt}
- Strongest reply after the move played: ${replyText || 'none'}
- Concrete consequence of the move: ${consequenceText || 'the opponent gets the initiative'}
- Opener: ${opening}
- Recent moves: ${recentMoves}

${replacementInstruction}

Speak directly to the student. Use "you" if they made the move; otherwise say "your opponent". Be specific and useful, not generic. If this was a mistake, explain the concrete problem and what the move should have accomplished. One or two short sentences, maximum 30 words. No greeting, name, markdown, engine jargon, evaluation numbers or filler.`;
}

async function requestGeminiCoach(move, token) {
  if (!GEMINI_ENDPOINT) return;

  const cacheKey = geminiCacheKey(move);
  const cached = readGeminiCache(cacheKey);
  if (cached) {
    if (token === state.geminiToken && state.gradedMoves[state.currentIndex - 1] === move) {
      applyGeminiCoach(cached, move);
    }
    return;
  }

  state.geminiAbort?.abort();
  state.geminiAbort = new AbortController();
  const controller = state.geminiAbort;
  const timeout = window.setTimeout(() => controller.abort(), 20000);

  try {
    const response = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: GEMINI_SYSTEM_PROMPT }]
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: buildGeminiPrompt(move) }]
          }
        ],
        generationConfig: {
          temperature: 0.75,
          topP: 0.9,
          maxOutputTokens: 120
        }
      })
    });

    window.clearTimeout(timeout);
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const apiError = new Error(payload?.error?.message || `Gemini request failed with HTTP ${response.status}`);
      apiError.status = response.status;
      throw apiError;
    }

    const parts = payload?.candidates?.[0]?.content?.parts || [];
    const text = parts
      .filter((part) => typeof part?.text === 'string' && !part.thought)
      .map((part) => part.text)
      .join(' ')
      .trim();

    if (!text) {
      const noText = new Error('Gemini returned no coaching text.');
      noText.status = 502;
      throw noText;
    }

    const cleanText = sanitizeCoachReply(text);
    if (!cleanText) throw new Error('Gemini returned an empty coaching note.');
    storeGeminiCache(cacheKey, cleanText);

    if (token !== state.geminiToken) return;
    if (state.gradedMoves[state.currentIndex - 1] !== move) return;

    applyGeminiCoach(cleanText, move);
  } catch (error) {
    window.clearTimeout(timeout);
    if (token !== state.geminiToken) return;

    if (error?.name === 'AbortError') {
      if (ui.coachLoading) ui.coachLoading.hidden = true;
      setCoachSource('Local', {
        title: 'The AI coach took too long — using the on-device explanation'
      });
      setCoachStatus('Ready');
      return;
    }

    const status = Number(error?.status);
    if (status === 429) {
      state.geminiCooldownUntil = Date.now() + 60000;
    } else if ([400, 401, 403, 404].includes(status) || status === 502) {
      state.geminiDisabledUntil = Date.now() + 10 * 60 * 1000;
    } else {
      state.geminiCooldownUntil = Date.now() + 120000;
    }

    console.warn('Gemini coach unavailable; keeping the local explanation.', error);
    if (ui.coachLoading) ui.coachLoading.hidden = true;
    setCoachSource('Local', {
      title: 'Gemini is unavailable right now — using the on-device coach'
    });
    setCoachStatus('Ready');
  } finally {
    window.clearTimeout(timeout);
    if (state.geminiAbort === controller) state.geminiAbort = null;
  }
}

function sanitizeCoachReply(raw) {
  let text = String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<<[^>]*>>/g, ' ')
    .replace(/^Coach(?: David)?\s*:\s*/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/[*_#`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';
  const sentences = text.match(/[^.!?]+[.!?]+(?:["'”’]|$)/g);
  if (sentences && sentences.length > 2) {
    text = sentences.slice(0, 2).join(' ').trim();
  }
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > 40) {
    text = `${words.slice(0, 40).join(' ').replace(/[,;:]+$/, '')}.`;
  }
  if (text.length > 360) {
    const cut = text.slice(0, 360);
    const lastStop = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'));
    text = `${cut.slice(0, lastStop > 180 ? lastStop + 1 : 357).trim()}${lastStop > 180 ? '' : '…'}`;
  }
  return `${text[0]?.toUpperCase() || ''}${text.slice(1)}`;
}

function ensureReplacementAdvice(text, move) {
  if (!['inaccuracy', 'mistake', 'blunder'].includes(move.grade.id)) return text;
  if (!move.bestSan || move.bestSan === move.san) return text;

  const normalise = (value) => String(value || '').toLowerCase().replace(/[+#]/g, '').replace(/\s+/g, '');
  if (normalise(text).includes(normalise(move.bestSan))) return text;

  const purpose = move.bestMove ? movePurpose(move.bestMove) : '';
  const subject = move.isUserMove ? 'You should have played' : 'Your opponent should have played';
  const advice = `${subject} ${move.bestSan}${purpose ? `, which ${purpose}` : ''}.`;
  return `${text.trim()} ${advice}`;
}

function applyGeminiCoach(text, move) {
  if (!text || !state.analysisDone) return;
  if (state.gradedMoves[state.currentIndex - 1] !== move) return;

  text = ensureReplacementAdvice(text, move);
  state.currentCoachText = text;
  if (ui.coachText) ui.coachText.textContent = text;
  if (ui.coachLoading) ui.coachLoading.hidden = true;
  state.currentSpeech = text;
  setCoachSource('Gemini', {
    gemini: true,
    title: 'Personalised note generated with Gemini 2.5 Flash'
  });
  setCoachStatus('Ready');
  updateSpeakerButton();
}

/* ============================================================================
   8. Kokoro voice narration with Heart and Onyx
   ========================================================================== */

const KOKORO_WORKER_SOURCE = `
import { KokoroTTS, TextSplitterStream } from ${JSON.stringify(KOKORO_LIBRARY_URL)};

const MODEL_ID = ${JSON.stringify(KOKORO_MODEL_ID)};
const DTYPE = ${JSON.stringify(KOKORO_DTYPE)};
let tts = null;
let loadTask = null;
let warmVoice = "af_heart";
const canceled = new Set();
const jobs = [];
let jobRunning = false;

function errorMessage(error) {
  if (!error) return "Unknown voice error";
  if (typeof error === "string") return error;
  return String(error.message || error);
}

function sendProgress(update) {
  self.postMessage({
    type: "progress",
    status: String((update && update.status) || ""),
    file: String((update && update.file) || ""),
    progress: Number(update && update.progress) || 0,
    loaded: Number(update && update.loaded) || 0,
    total: Number(update && update.total) || 0
  });
}

function loadModel(voice) {
  if (voice === "am_onyx" || voice === "af_heart") warmVoice = voice;
  if (tts) return Promise.resolve(tts);
  if (loadTask) return loadTask;

  loadTask = KokoroTTS.from_pretrained(MODEL_ID, {
    dtype: DTYPE,
    device: "wasm",
    progress_callback: sendProgress
  })
    .then(async (model) => {
      tts = model;
      try {
        await model.generate("Ready.", { voice: warmVoice, speed: 1 });
      } catch (error) {
        /* Warm-up is optional. */
      }
      self.postMessage({ type: "ready" });
      return model;
    })
    .catch((error) => {
      self.postMessage({ type: "error", scope: "load", message: errorMessage(error) });
      throw error;
    })
    .finally(() => {
      loadTask = null;
    });

  return loadTask;
}

async function speakJob(data) {
  const id = data.id;
  const text = String(data.text || "").replace(/\\s+/g, " ").trim().slice(0, 600);
  const voice = data.voice === "am_onyx" ? "am_onyx" : "af_heart";

  if (canceled.has(id)) {
    canceled.delete(id);
    self.postMessage({ type: "stream-canceled", id });
    return;
  }

  try {
    if (!tts) await loadModel(voice);
    if (!tts) throw new Error("The voice model is not ready.");
    if (!text) throw new Error("There is no text to speak.");

    let count = 0;
    const splitter = new TextSplitterStream();
    splitter.push(text);
    splitter.close();
    for await (const part of tts.stream(splitter, { voice, speed: 1 })) {
      if (canceled.has(id)) break;
      const wav = part.audio.toWav();
      self.postMessage({
        type: "audio-chunk",
        id,
        index: count,
        text: String(part.text || ""),
        wav
      }, [wav]);
      count += 1;
    }

    if (canceled.has(id)) {
      canceled.delete(id);
      self.postMessage({ type: "stream-canceled", id });
      return;
    }

    if (!count) throw new Error("The voice model returned no audio.");
    self.postMessage({ type: "stream-end", id, chunks: count });
  } catch (error) {
    const wasCanceled = canceled.delete(id);
    if (!wasCanceled) {
      self.postMessage({ type: "error", scope: "speak", id, message: errorMessage(error) });
    }
  }
}

function enqueueJob(job) {
  jobs.push(job);
  runJobs();
}

async function runJobs() {
  if (jobRunning) return;
  jobRunning = true;
  while (jobs.length) {
    const job = jobs.shift();
    try {
      await job();
    } catch (error) {
      /* Each job reports its own errors. */
    }
  }
  jobRunning = false;
}

self.onmessage = (event) => {
  const data = event.data || {};

  if (data.type === "load") {
    loadModel(data.warmVoice).catch(() => {});
    return;
  }

  if (data.type === "cancel") {
    if (data.id !== undefined) canceled.add(data.id);
    return;
  }

  if (data.type === "speak") {
    enqueueJob(() => speakJob(data));
  }
};
`;

function isKokoroSupported() {
  return Boolean(
    typeof window.Worker === 'function' &&
    typeof window.Blob === 'function' &&
    typeof window.URL?.createObjectURL === 'function' &&
    typeof window.WebAssembly === 'object' &&
    (typeof window.AudioContext === 'function' || typeof window.webkitAudioContext === 'function')
  );
}

function getSelectedKokoroVoice() {
  return KOKORO_VOICES.find((voice) => voice.id === state.selectedKokoroVoice) || KOKORO_VOICES[0];
}

function initVoice() {
  populateVoiceSelect();
  updateVoiceToggleUI();
  installVoiceAudioUnlock();

  if (!isKokoroSupported()) {
    console.info('Kokoro voices are unavailable in this browser (Worker, WebAssembly or Web Audio missing).');
  }
}

function allowKokoroRetry() {
  if (!state.kokoroError && !state.kokoroRetryAfter) return;
  state.kokoroError = null;
  state.kokoroRetryAfter = 0;
  updateVoiceToggleUI();
}

function installVoiceAudioUnlock() {
  if (state.voiceUnlockInstalled) return;
  state.voiceUnlockInstalled = true;

  const unlock = () => {
    if (!isKokoroSupported()) return;
    const context = ensureVoiceAudioContext();
    if (context && context.state === 'suspended') {
      context.resume().catch(() => {});
    }
  };

  document.addEventListener('pointerdown', unlock, { passive: true });
  document.addEventListener('keydown', unlock);
}

function ensureVoiceAudioContext() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;

  if (!state.voiceAudioContext || state.voiceAudioContext.state === 'closed') {
    try {
      state.voiceAudioContext = new AudioContextClass();
    } catch (error) {
      console.warn('Could not create the voice audio context:', error);
      return null;
    }
  }

  return state.voiceAudioContext;
}

function ensureKokoroWorker() {
  if (state.kokoroWorker) return state.kokoroWorker;

  const workerUrl = URL.createObjectURL(new Blob([KOKORO_WORKER_SOURCE], { type: 'text/javascript' }));
  let worker;
  try {
    worker = new Worker(workerUrl, { type: 'module' });
  } catch (error) {
    URL.revokeObjectURL(workerUrl);
    throw error;
  }

  state.kokoroWorker = worker;
  state.kokoroWorkerUrl = workerUrl;
  worker.onmessage = handleKokoroMessage;
  worker.onerror = handleKokoroWorkerError;
  return worker;
}

function resetKokoroWorker() {
  if (state.kokoroWorker) {
    state.kokoroWorker.onmessage = null;
    state.kokoroWorker.onerror = null;
    try {
      state.kokoroWorker.terminate();
    } catch {
      /* Ignore worker shutdown differences. */
    }
    state.kokoroWorker = null;
  }

  if (state.kokoroWorkerUrl) {
    try {
      URL.revokeObjectURL(state.kokoroWorkerUrl);
    } catch {
      /* Ignore URL cleanup differences. */
    }
    state.kokoroWorkerUrl = '';
  }
}

function ensureKokoroReady() {
  if (state.kokoroReady) return Promise.resolve();
  if (!isKokoroSupported()) {
    return Promise.reject(new Error('Kokoro voices are not supported in this browser.'));
  }
  if (state.kokoroLoadPromise) return state.kokoroLoadPromise;
  if (state.kokoroError && Date.now() < state.kokoroRetryAfter) {
    return Promise.reject(new Error(state.kokoroError));
  }

  state.kokoroError = null;
  state.kokoroLoading = true;
  state.kokoroProgress = 0;
  state.kokoroLastFile = '';
  if (state.playing && state.playbackMode === 'highlights') {
    setGuidedAdvanceTimer(600000);
  }

  const firstLoad = readStorage(KOKORO_NOTICE_KEY, '') !== 'true';
  if (firstLoad) {
    writeStorage(KOKORO_NOTICE_KEY, 'true');
    showToast(
      'First voice use downloads about 100 MB of Kokoro model files. Heart and Onyx then run on this device and are cached for next time.',
      'info',
      9000
    );
  } else {
    showToast('Loading the Heart and Onyx voice model…', 'info', 4000);
  }

  let worker;
  try {
    worker = ensureKokoroWorker();
  } catch (error) {
    state.kokoroLoading = false;
    state.kokoroError = error?.message || String(error);
    updateVoiceToggleUI();
    return Promise.reject(error);
  }

  state.kokoroLoadPromise = new Promise((resolve, reject) => {
    state.kokoroLoadResolve = resolve;
    state.kokoroLoadReject = reject;
  });
  armKokoroLoadWatchdog();

  updateVoiceToggleUI();
  worker.postMessage({ type: 'load', warmVoice: state.selectedKokoroVoice });
  return state.kokoroLoadPromise;
}

function armKokoroLoadWatchdog() {
  window.clearTimeout(state.kokoroLoadTimer);
  state.kokoroLoadTimer = window.setTimeout(() => {
    if (state.kokoroReady || !state.kokoroLoadPromise) return;
    failKokoroLoad(new Error('The voice model stopped responding while loading.'));
  }, 180000);
}

function handleKokoroMessage(event) {
  const data = event.data || {};
  switch (data.type) {
    case 'progress':
      handleKokoroProgress(data);
      break;
    case 'ready':
      markKokoroReady();
      break;
    case 'audio-chunk':
      handleKokoroChunk(data);
      break;
    case 'stream-end':
      settleKokoroRequest(data.id, false);
      break;
    case 'stream-canceled':
      settleKokoroRequest(data.id, true);
      break;
    case 'error':
      handleKokoroError(data);
      break;
    default:
      break;
  }
}

function handleKokoroProgress(data) {
  const file = String(data.file || '');
  const status = String(data.status || '');
  const progress = Number(data.progress);

  if (status === 'done') {
    if (/\.onnx$/i.test(file)) state.kokoroProgress = 100;
  } else if (status === 'progress' && Number.isFinite(progress) && progress > 0) {
    state.kokoroProgress = clamp(Math.round(progress), 0, 100);
  }

  if (file) state.kokoroLastFile = file;
  armKokoroLoadWatchdog();
  updateVoiceToggleUI();

  if (state.analysisDone && !state.reviewBusy && !state.isSpeaking) {
    if (status === 'done' && state.kokoroProgress >= 100) {
      setCoachStatus('Preparing voice…');
    } else {
      setCoachStatus(`Loading voice ${state.kokoroProgress}%`);
    }
  }
}

function markKokoroReady() {
  state.kokoroReady = true;
  state.kokoroLoading = false;
  state.kokoroProgress = 100;
  state.kokoroError = null;

  const resolve = state.kokoroLoadResolve;
  window.clearTimeout(state.kokoroLoadTimer);
  state.kokoroLoadTimer = null;
  state.kokoroLoadPromise = null;
  state.kokoroLoadResolve = null;
  state.kokoroLoadReject = null;
  if (resolve) resolve();

  updateVoiceToggleUI();
  if (state.analysisDone && !state.isSpeaking) setCoachStatus('Ready');
}

function handleKokoroError(data) {
  const error = new Error(data.message || 'The voice model reported an error.');

  if (data.scope === 'load') {
    failKokoroLoad(error);
    return;
  }

  const active = state.kokoroActiveRequest;
  if (active && active.id === data.id) {
    state.kokoroActiveRequest = null;
    window.clearTimeout(active.timeoutId);
    active.reject(error);
  }
}

function handleKokoroWorkerError(event) {
  if (event?.preventDefault) event.preventDefault();
  failKokoroLoad(new Error(event?.message || 'The voice worker stopped unexpectedly.'));
}

function failKokoroLoad(error) {
  const message = error?.message || String(error || 'Unknown voice error');
  console.warn('Kokoro voice unavailable:', message);

  state.kokoroError = message;
  state.kokoroLoading = false;
  state.kokoroReady = false;
  state.kokoroProgress = 0;
  state.kokoroRetryAfter = Date.now() + 120000;
  state.kokoroGenerating = false;

  const reject = state.kokoroLoadReject;
  window.clearTimeout(state.kokoroLoadTimer);
  state.kokoroLoadTimer = null;
  state.kokoroLoadPromise = null;
  state.kokoroLoadResolve = null;
  state.kokoroLoadReject = null;
  if (reject) reject(new Error(message));

  const active = state.kokoroActiveRequest;
  state.kokoroActiveRequest = null;
  if (active) {
    window.clearTimeout(active.timeoutId);
    active.reject(new Error(message));
  }

  flushKokoroQueue();
  cancelKokoroPrefetches();
  resetKokoroWorker();
  updateVoiceToggleUI();

  showToast('The coach voice could not load. Check your connection and try again.', 'error', 7000);

  if (state.playing && state.playbackMode === 'highlights') {
    setGuidedAdvanceTimer(6000);
  } else if (state.analysisDone && !state.isSpeaking) {
    setCoachStatus('Ready');
  }
}

function populateVoiceSelect() {
  if (!ui.voiceSelect) return;

  ui.voiceSelect.replaceChildren();
  for (const voice of KOKORO_VOICES) {
    const option = document.createElement('option');
    option.value = voice.id;
    option.textContent = voice.label;
    ui.voiceSelect.appendChild(option);
  }

  ui.voiceSelect.value = state.selectedKokoroVoice;
  ui.voiceSelect.disabled = !isKokoroSupported();
  updateVoiceSelectionTitle();
}

function updateVoiceSelectionTitle() {
  if (!ui.voiceSelect) return;
  const voice = getSelectedKokoroVoice();
  ui.voiceSelect.title = `${voice.label} · Kokoro voice running locally in your browser. First use downloads about 100 MB.`;
}

function updateVoiceToggleUI() {
  const supported = isKokoroSupported();

  if (ui.voiceToggle) {
    ui.voiceToggle.disabled = !supported;
    ui.voiceToggle.setAttribute('aria-pressed', String(Boolean(state.voiceEnabled && supported)));
    ui.voiceToggle.title = !supported
      ? 'Kokoro voices are not supported in this browser'
      : state.voiceEnabled
        ? 'Mute the coach voice'
        : 'Unmute the coach voice';
  }

  if (ui.voiceLabel) {
    if (!supported) {
      ui.voiceLabel.textContent = 'Voice unavailable';
    } else if (!state.voiceEnabled) {
      ui.voiceLabel.textContent = 'Muted';
    } else if (state.kokoroError) {
      ui.voiceLabel.textContent = 'Voice error';
    } else if (state.kokoroLoading) {
      ui.voiceLabel.textContent = state.kokoroProgress > 0
        ? `Voice ${state.kokoroProgress}%`
        : 'Voice loading';
    } else if (state.isSpeaking) {
      ui.voiceLabel.textContent = 'Speaking';
    } else {
      ui.voiceLabel.textContent = 'Voice on';
    }
  }

  if (ui.voiceSelect) ui.voiceSelect.disabled = !supported;
  updateSpeakerButton();
}

function updateSpeakerButton() {
  if (!ui.speakBtn) return;
  const available = isKokoroSupported();
  const hasSpeech = Boolean(state.currentSpeech || state.currentCoachText);

  ui.speakBtn.disabled = !available || !state.voiceEnabled || !hasSpeech || state.reviewBusy;
  ui.speakBtn.title = !available
    ? 'Kokoro voices are not supported in this browser'
    : !state.voiceEnabled
      ? 'Unmute the coach to hear this tip'
      : !hasSpeech
        ? 'Advance to a move to hear the coach'
        : 'Hear this tip again';
}

function handleVoiceChange() {
  if (!ui.voiceSelect) return;
  const value = ui.voiceSelect.value;
  if (!KOKORO_VOICES.some((voice) => voice.id === value)) return;
  if (value === state.selectedKokoroVoice) return;

  state.selectedKokoroVoice = value;
  writeStorage(KOKORO_VOICE_KEY, value);
  state.kokoroAudioCache.clear();
  cancelKokoroPrefetches();
  updateVoiceSelectionTitle();
  updateVoiceToggleUI();

  if (state.voiceEnabled && state.moves.length) {
    allowKokoroRetry();
    cancelSpeech();
    speakText(state.currentSpeech || VOICE_SAMPLE_TEXT);
  }
}

function toggleVoice() {
  if (!isKokoroSupported()) return;

  state.voiceEnabled = !state.voiceEnabled;
  writeStorage(VOICE_ENABLED_KEY, state.voiceEnabled ? 'true' : 'false');

  if (!state.voiceEnabled) {
    cancelKokoroPrefetches();
    cancelSpeech();
    setCoachStatus('Ready');
    if (state.playing && state.playbackMode === 'highlights') {
      scheduleGuidedAdvance();
    }
  } else if (state.moves.length && !state.reviewBusy) {
    allowKokoroRetry();
    speakText(state.currentSpeech || VOICE_SAMPLE_TEXT);
  }

  updateVoiceToggleUI();
}

function speakCurrentCoach() {
  allowKokoroRetry();
  if (!state.currentSpeech) {
    if (state.currentCoachText) {
      speakText(state.currentCoachText);
    } else {
      showToast('Advance to a move to hear the coach.', 'info');
    }
    return;
  }
  speakText(state.currentSpeech);
}

function scheduleVoiceNarration(text, delay = 450) {
  window.clearTimeout(state.voiceDebounceTimer);
  state.voiceDebounceTimer = null;
  if (!text || !state.voiceEnabled) return;

  state.voiceDebounceTimer = window.setTimeout(() => {
    state.voiceDebounceTimer = null;
    speakText(text);
  }, delay);
}

function cancelSpeech() {
  state.speakingToken += 1;
  window.clearTimeout(state.voiceDebounceTimer);
  state.voiceDebounceTimer = null;
  flushKokoroQueue('speech');
  cancelActiveKokoroRequest('speech');
  stopVoiceAudioPlayback();
  state.isSpeaking = false;
  ui.coachCard?.classList.remove('is-speaking');
  if (state.analysisDone) setCoachStatus('Ready');
  updateVoiceToggleUI();
}

function stopVoiceAudioPlayback() {
  const session = state.kokoroPlayback;
  state.kokoroPlayback = null;
  if (!session) return;

  session.finishedAll = true;
  for (const source of session.sources) {
    source.onended = null;
    try {
      source.stop();
    } catch {
      /* A source that already stopped throws; ignore it. */
    }
    try {
      source.disconnect();
    } catch {
      /* Ignore disconnection differences. */
    }
  }
  session.sources.clear();
}

function kokoroCacheKey(voice, text) {
  return `${KOKORO_CACHE_VERSION}|${voice}|${text}`;
}

function openKokoroCache() {
  if (state.kokoroDbPromise) return state.kokoroDbPromise;

  state.kokoroDbPromise = new Promise((resolve) => {
    if (!('indexedDB' in window)) {
      resolve(null);
      return;
    }

    let request;
    try {
      request = window.indexedDB.open(KOKORO_CACHE_DB, 1);
    } catch {
      resolve(null);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(KOKORO_CACHE_STORE)) {
        const store = db.createObjectStore(KOKORO_CACHE_STORE, { keyPath: 'key' });
        store.createIndex('updated', 'updated');
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          /* Ignore close differences. */
        }
        state.kokoroDbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });

  return state.kokoroDbPromise;
}

async function readKokoroCache(key) {
  const db = await openKokoroCache();
  if (!db) return null;

  return new Promise((resolve) => {
    let tx;
    try {
      tx = db.transaction(KOKORO_CACHE_STORE, 'readonly');
    } catch {
      resolve(null);
      return;
    }

    const request = tx.objectStore(KOKORO_CACHE_STORE).get(key);
    request.onsuccess = () => {
      const chunks = request.result?.chunks;
      if (!Array.isArray(chunks) || !chunks.length) {
        resolve(null);
        return;
      }
      const valid = chunks.filter((chunk) => chunk instanceof ArrayBuffer && chunk.byteLength > 0);
      resolve(valid.length ? valid : null);
    };
    request.onerror = () => resolve(null);
    tx.onerror = () => resolve(null);
  });
}

async function writeKokoroCache(key, chunks) {
  const db = await openKokoroCache();
  if (!db) return;

  try {
    const tx = db.transaction(KOKORO_CACHE_STORE, 'readwrite');
    const store = tx.objectStore(KOKORO_CACHE_STORE);
    store.put({ key, chunks, updated: Date.now() });

    const countRequest = store.count();
    countRequest.onsuccess = () => {
      let excess = countRequest.result - KOKORO_CACHE_LIMIT;
      if (excess <= 0) return;
      const cursorRequest = store.index('updated').openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor || excess <= 0) return;
        cursor.delete();
        excess -= 1;
        cursor.continue();
      };
    };
    tx.onerror = () => {};
  } catch {
    /* Storage may be unavailable or full; voice still plays from memory. */
  }
}

async function getCachedKokoroChunks(key) {
  const memory = state.kokoroAudioCache.get(key);
  if (memory?.length) {
    state.kokoroAudioCache.delete(key);
    state.kokoroAudioCache.set(key, memory);
    return memory;
  }

  const stored = await readKokoroCache(key);
  if (stored?.length) {
    state.kokoroAudioCache.set(key, stored);
    return stored;
  }
  return null;
}

function storeKokoroChunks(key, chunks) {
  if (!chunks?.length) return;

  state.kokoroAudioCache.delete(key);
  state.kokoroAudioCache.set(key, chunks);
  while (state.kokoroAudioCache.size > KOKORO_CACHE_MEMORY_LIMIT) {
    const oldestKey = state.kokoroAudioCache.keys().next().value;
    if (!oldestKey) break;
    state.kokoroAudioCache.delete(oldestKey);
  }

  writeKokoroCache(key, chunks).catch(() => {});
}

function enqueueKokoroTask(kind, key, task, { front = false } = {}) {
  return new Promise((resolve, reject) => {
    const entry = { kind, key, task, resolve, reject };
    if (front) {
      state.kokoroQueue.unshift(entry);
    } else {
      state.kokoroQueue.push(entry);
    }
    runKokoroQueue();
  });
}

function runKokoroQueue() {
  if (state.kokoroBusy) return;
  const entry = state.kokoroQueue.shift();
  if (!entry) return;

  state.kokoroBusy = true;
  Promise.resolve()
    .then(entry.task)
    .then(entry.resolve, entry.reject)
    .finally(() => {
      state.kokoroBusy = false;
      runKokoroQueue();
    });
}

function flushKokoroQueue(kind = '') {
  const remaining = [];
  for (const entry of state.kokoroQueue) {
    if (!kind || entry.kind === kind) {
      entry.resolve(null);
    } else {
      remaining.push(entry);
    }
  }
  state.kokoroQueue = remaining;
}

function cancelActiveKokoroRequest(kind) {
  const active = state.kokoroActiveRequest;
  if (!active) return;
  if (kind && active.kind !== kind) return;

  state.kokoroActiveRequest = null;
  window.clearTimeout(active.timeoutId);
  try {
    state.kokoroWorker?.postMessage({ type: 'cancel', id: active.id });
  } catch {
    /* Ignore worker shutdown differences. */
  }
  active.resolve(null);
}

function cancelKokoroPrefetches() {
  state.kokoroPrefetchEpoch += 1;
  window.clearTimeout(state.kokoroPrefetchTimer);
  state.kokoroPrefetchTimer = null;
  flushKokoroQueue('prefetch');
  cancelActiveKokoroRequest('prefetch');
  state.kokoroPrefetches.clear();
}

function armKokoroTimeout(active) {
  window.clearTimeout(active.timeoutId);
  active.timeoutId = window.setTimeout(() => handleKokoroTimeout(active), 120000);
}

function handleKokoroTimeout(active) {
  if (state.kokoroActiveRequest !== active) return;

  state.kokoroActiveRequest = null;
  try {
    state.kokoroWorker?.postMessage({ type: 'cancel', id: active.id });
  } catch {
    /* Ignore worker shutdown differences. */
  }
  active.reject(new Error('The voice took too long to generate.'));

  resetKokoroWorker();
  state.kokoroReady = false;
  state.kokoroLoading = false;
  state.kokoroGenerating = false;
  cancelKokoroPrefetches();
  updateVoiceToggleUI();

  if (active.kind === 'speech') {
    showToast('The coach voice timed out. The model will reload on the next try.', 'error', 6000);
    if (state.playing && state.playbackMode === 'highlights') {
      setGuidedAdvanceTimer(6000);
    }
  }
}

function requestKokoroStream(text, voice, onChunk, { kind = 'speech', key = '' } = {}) {
  return new Promise((resolve, reject) => {
    if (!state.kokoroWorker) {
      reject(new Error('The voice worker is not running.'));
      return;
    }

    if (state.kokoroActiveRequest) {
      if (kind === 'prefetch' && state.kokoroActiveRequest.kind === 'speech') {
        reject(new Error('Speech is already in progress.'));
        return;
      }
      cancelActiveKokoroRequest();
    }

    const id = ++state.kokoroRequestCounter;
    const active = {
      id,
      kind,
      key,
      chunks: [],
      onChunk,
      resolve,
      reject,
      timeoutId: 0
    };
    state.kokoroActiveRequest = active;
    armKokoroTimeout(active);

    try {
      state.kokoroWorker.postMessage({ type: 'speak', id, text, voice });
    } catch (error) {
      if (state.kokoroActiveRequest === active) state.kokoroActiveRequest = null;
      window.clearTimeout(active.timeoutId);
      reject(error);
    }
  });
}

function handleKokoroChunk(data) {
  const active = state.kokoroActiveRequest;
  if (!active || active.id !== data.id) return;

  const wav = data.wav;
  if (!(wav instanceof ArrayBuffer) || wav.byteLength === 0) return;

  active.chunks.push(wav);
  armKokoroTimeout(active);
  if (typeof active.onChunk === 'function') {
    try {
      active.onChunk(wav, data.index, data.text);
    } catch (error) {
      console.warn('Kokoro audio chunk handling failed:', error);
    }
  }
}

function settleKokoroRequest(id, canceled) {
  const active = state.kokoroActiveRequest;
  if (!active || active.id !== id) return;

  state.kokoroActiveRequest = null;
  window.clearTimeout(active.timeoutId);
  active.resolve(canceled ? null : active.chunks);
}

function prefetchGuidedTexts({ afterPly = state.currentIndex, limit = 3 } = {}) {
  const texts = [];
  const seen = new Set();
  const startPly = Math.max(0, Number(afterPly) || 0);

  for (const ply of state.highlightPlies) {
    if (ply <= startPly) continue;
    const move = state.gradedMoves[ply - 1];
    if (!move) continue;
    const speech = buildLocalCoach(move).speech;
    if (!speech || seen.has(speech)) continue;
    texts.push(speech);
    seen.add(speech);
    if (texts.length >= limit) break;
  }

  return texts;
}

function promoteKokoroPrefetch(record) {
  const index = state.kokoroQueue.findIndex(
    (entry) => entry.kind === 'prefetch' && entry.key === record.key
  );
  if (index <= 0) return;
  const [entry] = state.kokoroQueue.splice(index, 1);
  state.kokoroQueue.unshift(entry);
}

function preemptPrefetchesForSpeech(key) {
  state.kokoroPrefetchEpoch += 1;
  const active = state.kokoroActiveRequest;
  if (active && active.kind === 'prefetch' && active.key !== key) {
    cancelActiveKokoroRequest('prefetch');
  }

  const remaining = [];
  for (const entry of state.kokoroQueue) {
    if (entry.kind === 'prefetch' && entry.key !== key) {
      entry.resolve(null);
    } else {
      remaining.push(entry);
    }
  }
  state.kokoroQueue = remaining;
}

function prefetchKokoroLine(text) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  if (!normalized) return Promise.resolve(null);
  if (!state.voiceEnabled || !state.kokoroReady || !isKokoroSupported()) {
    return Promise.resolve(null);
  }

  const voice = state.selectedKokoroVoice;
  const key = kokoroCacheKey(voice, normalized);
  const existing = state.kokoroPrefetches.get(key);
  if (existing) return existing.promise;

  const record = {
    key,
    text: normalized,
    voice,
    chunks: [],
    listeners: new Set(),
    done: false
  };

  record.promise = enqueueKokoroTask('prefetch', key, async () => {
    if (!state.voiceEnabled || state.kokoroPrefetches.get(key) !== record) return null;

    const cached = await getCachedKokoroChunks(key);
    if (cached?.length) {
      for (const wav of cached) {
        record.chunks.push(wav);
        for (const listener of Array.from(record.listeners)) {
          try {
            listener(wav);
          } catch {
            /* A listener belongs to a playback session that may have ended. */
          }
        }
      }
      return cached;
    }

    const chunks = await requestKokoroStream(
      normalized,
      voice,
      (wav) => {
        record.chunks.push(wav);
        for (const listener of Array.from(record.listeners)) {
          try {
            listener(wav);
          } catch {
            /* A listener belongs to a playback session that may have ended. */
          }
        }
      },
      { kind: 'prefetch', key }
    );

    if (chunks?.length) storeKokoroChunks(key, chunks);
    return chunks;
  });

  state.kokoroPrefetches.set(key, record);

  const cleanup = () => {
    record.done = true;
    if (state.kokoroPrefetches.get(key) === record) {
      state.kokoroPrefetches.delete(key);
    }
  };
  record.promise.then(cleanup, cleanup);

  return record.promise;
}

async function prefetchGuidedNarration({ limit = 3, afterPly = state.currentIndex, forPlayback = false, allowWhileAnalyzing = false } = {}) {
  if (!state.voiceEnabled || !isKokoroSupported()) return;
  if (!state.analysisDone && !allowWhileAnalyzing) return;
  if (state.reviewBusy && !allowWhileAnalyzing) return;
  if (forPlayback && (!state.playing || state.playbackMode !== 'highlights')) return;

  const epoch = state.kokoroPrefetchEpoch;
  const texts = prefetchGuidedTexts({ afterPly, limit });
  if (!texts.length) return;

  try {
    await ensureKokoroReady();
  } catch {
    return;
  }
  if (epoch !== state.kokoroPrefetchEpoch) return;

  for (const text of texts) {
    if (!state.voiceEnabled) return;
    if (!state.analysisDone && !allowWhileAnalyzing) return;
    if (epoch !== state.kokoroPrefetchEpoch) return;
    if (state.isSpeaking) return;
    if (forPlayback) {
      if (!state.playing || state.playbackMode !== 'highlights') return;
    } else if (!allowWhileAnalyzing && (state.playing || state.reviewBusy)) {
      return;
    }

    const key = kokoroCacheKey(state.selectedKokoroVoice, text);
    if (state.kokoroPrefetches.has(key)) continue;
    if (await getCachedKokoroChunks(key)) continue;

    try {
      await prefetchKokoroLine(text);
    } catch {
      return;
    }
  }
}

function prefetchEarlyGuidedNarration() {
  if (!state.voiceEnabled || state.analysisDone || state.provisionalPrefetchStarted) return;
  if (!isKokoroSupported()) return;
  if (state.analyses.length < 6) return;

  const completedMoves = state.analyses.length - 1;
  state.gradedMoves = gradeAllMoves();
  state.highlightPlies = buildHighlightPlies().filter((ply) => ply <= completedMoves);
  if (!state.highlightPlies.length) return;

  state.provisionalPrefetchStarted = true;
  prefetchGuidedNarration({ limit: 1, allowWhileAnalyzing: true }).catch(() => {});
}

function scheduleInitialGuidedPrefetch() {
  window.clearTimeout(state.kokoroPrefetchTimer);
  state.kokoroPrefetchTimer = window.setTimeout(() => {
    state.kokoroPrefetchTimer = null;
    prefetchGuidedNarration({ limit: 3 }).catch(() => {});
  }, 200);
}

function createKokoroPlaybackSession(token, context) {
  return {
    token,
    context,
    queued: 0,
    scheduled: 0,
    finished: 0,
    started: false,
    streamEnded: false,
    finishedAll: false,
    hadError: false,
    nextStart: 0,
    sources: new Set(),
    decodeChain: Promise.resolve()
  };
}

function queueKokoroChunk(session, wav) {
  if (!session || session.finishedAll || session.token !== state.speakingToken) return;

  session.queued += 1;
  session.decodeChain = session.decodeChain
    .then(async () => {
      if (session.finishedAll || session.token !== state.speakingToken) return;
      if (session.context.state === 'suspended') {
        await session.context.resume().catch(() => {});
      }
      if (session.finishedAll || session.token !== state.speakingToken) return;

      const buffer = await decodeVoiceWav(session.context, wav);
      if (session.finishedAll || session.token !== state.speakingToken) return;

      const startAt = Math.max(
        session.context.currentTime + 0.04,
        session.nextStart || 0
      );
      const source = session.context.createBufferSource();
      source.buffer = buffer;
      source.connect(session.context.destination);
      session.nextStart = startAt + buffer.duration + 0.015;
      session.sources.add(source);

      source.onended = () => {
        session.sources.delete(source);
        if (session.finishedAll || session.token !== state.speakingToken) return;
        session.finished += 1;
        maybeFinishKokoroSession(session);
      };

      if (!session.started) {
        session.started = true;
        state.isSpeaking = true;
        ui.coachCard?.classList.add('is-speaking');
        setCoachStatus('Speaking…');
        updateVoiceToggleUI();
        handleGuidedVoiceStarted();
      }

      try {
        source.start(startAt);
        session.scheduled += 1;
      } catch (error) {
        console.warn('Could not start Kokoro playback:', error);
        session.sources.delete(source);
        session.hadError = true;
        session.queued = Math.max(0, session.queued - 1);
        maybeFinishKokoroSession(session);
      }
    })
    .catch((error) => {
      console.warn('Could not decode Kokoro audio:', error);
      session.hadError = true;
      session.queued = Math.max(0, session.queued - 1);
      maybeFinishKokoroSession(session);
    });
}

function markKokoroSessionEnded(session) {
  if (!session || session.finishedAll) return;
  session.streamEnded = true;
  maybeFinishKokoroSession(session);
}

function maybeFinishKokoroSession(session) {
  if (!session || session.finishedAll || !session.streamEnded) return;
  if (session.finished < session.queued) return;
  finishKokoroSession(session, session.scheduled > 0 && !session.hadError);
}

function finishKokoroSession(session, success) {
  if (!session || session.finishedAll) return;
  session.finishedAll = true;
  if (state.kokoroPlayback === session) state.kokoroPlayback = null;
  if (session.token !== state.speakingToken) return;

  state.isSpeaking = false;
  ui.coachCard?.classList.remove('is-speaking');
  setCoachStatus('Ready');
  updateVoiceToggleUI();
  handleGuidedVoiceEnded(success);
}

function attachKokoroPrefetch(session, record) {
  const waiting = record.chunks.length === 0;
  for (const wav of record.chunks.slice()) {
    queueKokoroChunk(session, wav);
  }

  const listener = (wav) => queueKokoroChunk(session, wav);
  record.listeners.add(listener);

  if (waiting) {
    state.kokoroGenerating = true;
    state.kokoroGenerationToken = session.token;
    setCoachStatus('Generating voice…');
  }

  record.promise.then(
    () => {
      record.listeners.delete(listener);
      if (state.kokoroGenerationToken === session.token) state.kokoroGenerating = false;
      if (session.token !== state.speakingToken) return;
      markKokoroSessionEnded(session);
    },
    (error) => {
      record.listeners.delete(listener);
      if (state.kokoroGenerationToken === session.token) state.kokoroGenerating = false;
      handleKokoroPlaybackError(session, error);
    }
  );
}

function decodeVoiceWav(context, wav) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (buffer) => {
      if (settled) return;
      settled = true;
      resolve(buffer);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    try {
      const result = context.decodeAudioData(wav.slice(0), done, fail);
      if (result && typeof result.then === 'function') result.then(done, fail);
    } catch (error) {
      fail(error);
    }
  });
}

async function runKokoroSpeechRequest(text, voice, token, session) {
  if (token !== state.speakingToken || !state.voiceEnabled) return null;

  await ensureKokoroReady();
  if (token !== state.speakingToken || !state.voiceEnabled) return null;

  state.kokoroGenerating = true;
  state.kokoroGenerationToken = token;
  setCoachStatus('Generating voice…');
  if (state.playing && state.playbackMode === 'highlights') {
    setGuidedAdvanceTimer(180000);
  }

  const key = kokoroCacheKey(voice, text);
  try {
    const chunks = await requestKokoroStream(
      text,
      voice,
      (wav) => queueKokoroChunk(session, wav),
      { kind: 'speech', key }
    );
    if (chunks?.length) storeKokoroChunks(key, chunks);
    return chunks;
  } finally {
    if (state.kokoroGenerationToken === token) state.kokoroGenerating = false;
  }
}

function handleKokoroPlaybackError(session, error) {
  if (!session || session.token !== state.speakingToken) return;

  console.warn('Coach voice failed:', error?.message || error);
  session.hadError = true;
  if (session.queued > 0) {
    session.streamEnded = true;
    maybeFinishKokoroSession(session);
  } else {
    finishKokoroSession(session, false);
  }

  if (state.kokoroReady) {
    showToast('The coach voice could not speak that line. Try again.', 'error', 4500);
  }
}

async function speakText(text) {
  if (!text || !state.voiceEnabled || !isKokoroSupported()) return;

  const spoken = String(text).replace(/\s+/g, ' ').trim().slice(0, 600);
  if (!spoken) return;

  const token = ++state.speakingToken;
  flushKokoroQueue('speech');
  cancelActiveKokoroRequest('speech');
  stopVoiceAudioPlayback();
  state.isSpeaking = false;
  ui.coachCard?.classList.remove('is-speaking');
  updateVoiceToggleUI();

  const voice = state.selectedKokoroVoice;
  const key = kokoroCacheKey(voice, spoken);

  const cached = await getCachedKokoroChunks(key);
  if (token !== state.speakingToken || !state.voiceEnabled) return;

  const context = ensureVoiceAudioContext();
  if (!context) {
    setCoachStatus('Ready');
    handleGuidedVoiceEnded(false);
    showToast('Voice playback is unavailable in this browser.', 'error', 5000);
    return;
  }

  const session = createKokoroPlaybackSession(token, context);
  state.kokoroPlayback = session;

  if (cached?.length) {
    for (const wav of cached) queueKokoroChunk(session, wav);
    markKokoroSessionEnded(session);
    return;
  }

  const prefetch = state.kokoroPrefetches.get(key);
  if (prefetch) {
    promoteKokoroPrefetch(prefetch);
    attachKokoroPrefetch(session, prefetch);
    return;
  }

  preemptPrefetchesForSpeech(key);

  try {
    const chunks = await enqueueKokoroTask(
      'speech',
      key,
      () => runKokoroSpeechRequest(spoken, voice, token, session),
      { front: true }
    );

    if (token !== state.speakingToken || !state.voiceEnabled) return;
    if (chunks?.length) {
      markKokoroSessionEnded(session);
    } else {
      handleKokoroPlaybackError(session, new Error('No voice audio was produced.'));
    }
  } catch (error) {
    if (token !== state.speakingToken) return;
    handleKokoroPlaybackError(session, error);
  }
}

/* ============================================================================
   Start the application once every module-level definition is ready.
   ========================================================================== */

init().catch((error) => {
  console.error('ChessLens failed to start:', error);
  const target = byId('lookupError');
  if (target) {
    target.textContent = 'ChessLens could not start. Please reload the page or run start.bat again.';
    target.hidden = false;
  }
  setEngineState('error', 'Startup error');
});

