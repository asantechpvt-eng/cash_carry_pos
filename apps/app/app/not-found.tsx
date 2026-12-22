import ErrorRecovery from "./ErrorRecovery";

// Missing page (owner Dec 22, 2026): a wrong or old address must
// never strand a counter screen — plain English with Back and
// Go to Till.
export default function NotFound() {
  return (
    <ErrorRecovery
      title="This page is not available"
      message="The page you opened does not exist, or it has moved. Your shop data is safe. Go back, or open the Till."
    />
  );
}
