import { ApprovalBroker } from "./approvals.ts";
import { ChosenMode, RememberedAllows, type OriginBook } from "./origins.ts";
import { Outside } from "./taint.ts";
import type { Provider } from "./types.ts";

export class ConversationGate {
  readonly approvals = new ApprovalBroker();
  readonly outside = new Outside();
  readonly allowed: RememberedAllows;
  readonly mode: ChosenMode;

  constructor(book: OriginBook) {
    this.allowed = new RememberedAllows(book);
    this.mode = new ChosenMode(book);
  }
}

const noModel = (): Promise<never> => Promise.reject(new Error("The model of this conversation is a program, so navvied has no model of its own to ask here."));

export const PROGRAM_IS_THE_MODEL: Provider = { retries: true, stream: noModel, complete: noModel };
