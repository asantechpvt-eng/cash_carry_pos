import { requireAdminSession } from "@/lib/guard";
import FeedbackApp from "./FeedbackApp";

export const dynamic = "force-dynamic";

// Customer Feedback (schema 030) — the restaurant's read side of the
// public collection surfaces. Session + PIN via requireAdminSession;
// the owner/supervisor role gate and the platform "feedback" feature
// switch are enforced by GET /api/feedback itself.
export default async function FeedbackPage() {
  await requireAdminSession();
  return <FeedbackApp />;
}
