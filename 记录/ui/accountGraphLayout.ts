import type { Account } from "../local/store"

export type AccountProvider = "workbuddy" | "raccoon"
export const accountProvider = (item: Account): AccountProvider => item.site === "raccoon" ? "raccoon" : "workbuddy"
export const accountMatchesProvider = (item: Account, provider: AccountProvider) => accountProvider(item) === provider
