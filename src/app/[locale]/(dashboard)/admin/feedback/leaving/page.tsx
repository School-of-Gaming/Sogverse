import {
  feedbackMetadata,
  FeedbackLeavingRoute,
} from "@/components/admin/feedback/feedback-routes";

export const generateMetadata = feedbackMetadata;

/** `/admin/feedback/leaving` — why parents cancelled, newest first. */
export default function AdminFeedbackLeavingRoute() {
  return <FeedbackLeavingRoute />;
}
