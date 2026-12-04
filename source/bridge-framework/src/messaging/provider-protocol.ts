export interface ChatRequestMessage {
  type: "chat.request";
  id: string;
  prompt?: string | undefined;
  model?: string | undefined;
  messages?: Array<{
    role: string;
    content: string;
  }> | undefined;
  ts?: number | undefined;
}
