import { refreshBalance as readBalance } from "../local/upstream"
import { createSharedRefresh } from "./sharedRefresh"

// Share concurrent reads; after a write, discard any read that began earlier.
const coordinator = createSharedRefresh(readBalance)
export const refreshBalance = coordinator.refresh
export const refreshBalanceAfterMutation = coordinator.afterMutation
