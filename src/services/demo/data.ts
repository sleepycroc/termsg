import type { ServiceId } from "../../core/types.ts";

export const ME = "나";

export interface SeedMessage {
  readonly sender: string;
  readonly text: string;
  /** Minutes after `DEMO_EPOCH`. */
  readonly minute: number;
}

export interface SeedChat {
  readonly title: string;
  readonly unread: number;
  readonly messages: readonly SeedMessage[];
}

export const DEMO_EPOCH = new Date("2026-12-15T09:00:00+09:00");

export const DEMO_SEED: Readonly<Record<ServiceId, readonly SeedChat[]>> = {
  kakao: [
    {
      title: "엄마",
      unread: 2,
      messages: [
        { sender: "엄마", text: "일어났니", minute: 0 },
        { sender: ME, text: "네 일어났어요", minute: 5 },
        { sender: "엄마", text: "오늘 비 온대", minute: 10 },
        { sender: "엄마", text: "우산 챙겨", minute: 11 },
        { sender: ME, text: "네", minute: 15 },
        { sender: "엄마", text: "아침은 먹었어?", minute: 30 },
        { sender: ME, text: "빵 먹었어요", minute: 32 },
        { sender: "엄마", text: "더 챙겨 먹지", minute: 33 },
        { sender: "엄마", text: "주말에 할머니 댁 갈 거야", minute: 60 },
        { sender: ME, text: "몇 시에요?", minute: 65 },
        { sender: "엄마", text: "토요일 10시", minute: 66 },
        { sender: ME, text: "알겠어요", minute: 70 },
        { sender: "엄마", text: "김치 가져갈래?", minute: 120 },
        { sender: ME, text: "네 조금만요", minute: 125 },
        { sender: "엄마", text: "통에 담아 둘게", minute: 126 },
        { sender: "엄마", text: "아빠가 전화하래", minute: 180 },
        { sender: ME, text: "이따 할게요", minute: 185 },
        { sender: "엄마", text: "점심은?", minute: 240 },
        { sender: ME, text: "김밥 먹었어요", minute: 245 },
        { sender: "엄마", text: "그걸로 되니", minute: 246 },
        { sender: ME, text: "배불러요", minute: 250 },
        { sender: "엄마", text: "저녁은 집에서 먹어", minute: 290 },
        { sender: ME, text: "오늘 늦어요", minute: 300 },
        { sender: "엄마", text: "알겠어", minute: 302 },
        { sender: "엄마", text: "밥 먹었니", minute: 540 },
      ],
    },
    {
      title: "대학동기방",
      unread: 5,
      messages: [
        { sender: "민수", text: "이번주 금요일 회식 어때?", minute: 420 },
        { sender: "지영", text: "좋아 7시?", minute: 425 },
        { sender: ME, text: "콜", minute: 430 },
      ],
    },
    {
      title: "김팀장",
      unread: 0,
      messages: [
        { sender: "김팀장", text: "내일 회의 10시로 변경합니다", minute: 120 },
        { sender: ME, text: "네 알겠습니다", minute: 125 },
      ],
    },
  ],
  imessage: [
    {
      title: "아빠",
      unread: 1,
      messages: [{ sender: "아빠", text: "주말에 집에 오니?", minute: 480 }],
    },
    {
      title: "택배 알림",
      unread: 0,
      messages: [{ sender: "택배 알림", text: "오늘 14시~16시 배송 예정입니다", minute: 60 }],
    },
  ],
  slack: [
    {
      title: "#general",
      unread: 3,
      messages: [
        { sender: "박디자", text: "시안 올렸어요", minute: 200 },
        { sender: "이개발", text: "확인했습니다", minute: 210 },
      ],
    },
    {
      title: "#dev",
      unread: 0,
      messages: [{ sender: "이개발", text: "배포 끝났어요", minute: 90 }],
    },
  ],
  mail: [
    {
      title: "인사팀",
      unread: 1,
      messages: [{ sender: "인사팀", text: "연말 회식 장소 안내", minute: 30 }],
    },
    {
      title: "GitHub",
      unread: 0,
      messages: [{ sender: "GitHub", text: "Your pull request was merged", minute: 10 }],
    },
  ],
  discord: [
    {
      title: "게임방",
      unread: 4,
      messages: [
        { sender: "철수", text: "오늘 밤 한 판?", minute: 500 },
        { sender: ME, text: "11시 가능", minute: 505 },
      ],
    },
    {
      title: "스터디",
      unread: 0,
      messages: [{ sender: "영희", text: "다음 주제는 타입 시스템", minute: 150 }],
    },
  ],
  instagram: [
    {
      title: "jiwoo_k",
      unread: 1,
      messages: [{ sender: "jiwoo_k", text: "사진 잘 나왔다!", minute: 360 }],
    },
  ],
};
