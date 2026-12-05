import { OverviewPage } from "./OverviewPage";

export function OperationsPage({ isAdmin }: { isAdmin: boolean }) {
  return <OverviewPage isAdmin={isAdmin} />;
}
