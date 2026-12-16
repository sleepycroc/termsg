/**
 * Every KakaoTalk for Mac (26.x) accessibility selector in one place. When the app
 * changes its UI, this file and `bun run kakao:dump` are where to start.
 */
export const KAKAO = {
  processName: "KakaoTalk",
  /** Title of the main window that holds the chat list. */
  mainWindowTitle: "카카오톡",
  /** Chat list tab button identifier, present only in the main window. */
  chatroomsTabId: "chatrooms",
  searchSubrole: "AXSearchField",
  /** The chat list row cell's name label. */
  nameLabelId: "_NS:40",
  unreadLabelId: "Count Label",
  searchCancelDescription: "취소",
  /** Kind prefixes the chat list puts before a room name; window titles omit them. */
  listPrefixes: ["나와의 채팅, ", "오픈채팅, ", "팀채팅, "],
  openItemTitles: ["채팅방 열기", "Open chat", "Open Chat"],
  composerDescription: "메시지 입력",
  /** The composer may hold its placeholder as real text. */
  composerPlaceholder: "메시지 입력",
  sendButtonTitle: "전송",
  /** Folded bubbles (about 500+ characters) end with this mark. */
  foldMark: "…",
  /** Menu bar path that shows the chat list window again: 창 > 채팅. */
  windowMenuTitles: ["창", "Window"],
  chatListMenuItem: "채팅",
} as const;

export const ROLE = {
  window: "AXWindow",
  table: "AXTable",
  row: "AXRow",
  cell: "AXCell",
  menu: "AXMenu",
  menuItem: "AXMenuItem",
  textArea: "AXTextArea",
  textField: "AXTextField",
  staticText: "AXStaticText",
  button: "AXButton",
  image: "AXImage",
} as const;

export const BUDGET = {
  /** Nodes visited when looking for one element in a window. */
  window: 3_000,
  /** Nodes visited inside one chat list or transcript row. */
  row: 120,
  /** Transcript rows walked per watch tick. */
  watchRows: 25,
  /** Top chat list rows compared each watch tick; a chat with a new message moves up. */
  watchListRows: 3,
  /** Watch ticks after which the whole chat list is parsed even if its top looks unchanged. */
  listRescanTicks: 15,
  /** Bubble centres closer than this to equal margins are separators. */
  centerTolerance: 12,
  /** Polls while waiting for KakaoTalk to react, and the pause between them. */
  waitPolls: 20,
  waitPauseMs: 150,
  watchIntervalMs: 2_000,
} as const;
