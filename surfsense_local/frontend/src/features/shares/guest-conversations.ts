import type { ShareTurn } from "./api"

export type Conversation = {
  key: string
  guest: number
  lastAt: string
  /** Oldest first. */
  turns: ShareTurn[]
}

export type Guest = { number: number; conversations: Conversation[] }

/**
 * The turns, newest first as the server sends them, sorted into who asked and
 * then which conversation. The guest and conversation last used come first.
 */
export function groupByGuest(turns: ShareTurn[]): Guest[] {
  const guests = new Map<number, Map<string, Conversation>>()
  for (const turn of turns) {
    let conversations = guests.get(turn.visitor_number)
    if (!conversations) {
      conversations = new Map()
      guests.set(turn.visitor_number, conversations)
    }
    const key = `${turn.visitor_number}:${turn.conversation}`
    const conversation = conversations.get(key)
    if (conversation) conversation.turns.unshift(turn)
    else
      conversations.set(key, {
        key,
        guest: turn.visitor_number,
        lastAt: turn.created_at,
        turns: [turn],
      })
  }
  return [...guests].map(([number, conversations]) => ({
    number,
    conversations: [...conversations.values()],
  }))
}
