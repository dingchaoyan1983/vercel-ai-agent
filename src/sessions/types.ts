import type { UIMessage } from 'ai';

export interface SessionMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface Session extends SessionMeta {
  messages: UIMessage[];
}
