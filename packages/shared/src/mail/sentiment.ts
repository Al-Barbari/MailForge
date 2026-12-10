export type LeadSentiment =
  | 'INTERESTED'
  | 'NOT_INTERESTED'
  | 'OUT_OF_OFFICE'
  | 'UNSUBSCRIBE'
  | 'NEUTRAL';

export function classifyReplySentiment(
  subject: string,
  bodyText: string,
): LeadSentiment {
  const text = `${subject}\n${bodyText}`.toLowerCase();

  if (
    /\b(unsubscribe|remove me|stop emailing|opt out|take me off)\b/.test(text)
  ) {
    return 'UNSUBSCRIBE';
  }

  if (
    /\b(out of office|ooo|automatic reply|auto-reply|on vacation|away from my desk)\b/.test(
      text,
    )
  ) {
    return 'OUT_OF_OFFICE';
  }

  if (
    /\b(not interested|no thanks|no thank you|pass for now|not a fit|not looking)\b/.test(
      text,
    )
  ) {
    return 'NOT_INTERESTED';
  }

  if (
    /\b(interested|sounds good|let'?s chat|book a call|schedule|send over|tell me more|yes|happy to connect)\b/.test(
      text,
    )
  ) {
    return 'INTERESTED';
  }

  return 'NEUTRAL';
}
