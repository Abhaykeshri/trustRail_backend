export type CalendarEvent = { eventId: string; requestId: string; conferenceUri?: string; status: 'PENDING'|'CONFIRMED'|'CANCELLED' };
export interface CalendarProvider { insertMeeting(input: { eventId: string; start: string; end: string; attendeeEmail: string; reviewerEmail: string }): Promise<CalendarEvent>; cancelMeeting(eventId: string): Promise<void>; }
export function deterministicMeetingId(caseId: string, revision: number, slot: string) { return `trustrail-${caseId}-${revision}-${new Date(slot).toISOString().replace(/[-:.TZ]/g, '')}`; }
