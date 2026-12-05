import { OverviewPage } from "./OverviewPage";

export function OperationsPage({ isAdmin, userId }: { isAdmin: boolean; userId: string }) {
  return <OverviewPage key={userId+":"+isAdmin} isAdmin={isAdmin} userId={userId} />;
}
