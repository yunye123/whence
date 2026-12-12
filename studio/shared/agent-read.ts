/** Only the server selects byte windows. Clients never supply a file path. */
export interface ShareRead {
  edit?: boolean;
  cardId?: string;
  media?: number;
  start?: number;
  end?: number;
}
export interface AgentReply {
  status: number;
  body: string;
  media?: { size: number; mime: string; bytes?: Uint8Array };
}
export const SHARE_CHUNK = 1024 * 1024;
export const SHARE_PATH = '/agent/boards/read/';
export const EDIT_PATH = '/agent/boards/edit/';
