import { useEffect, useRef, useState } from "scripting"
import {
  accountRotationEnabled, accounts, credentialSyncEnabled, fixedAccountUid,
  setAccountRotationEnabled, setCredentialSyncEnabled, setFixedAccountUid, type Account,
} from "../local/store"

type Notice = { text: string; tone: "blue" | "green" | "red" | "muted" }
export type ModelActions = {
  busy: boolean; cloudSync: boolean; rotation: boolean; fixedUid: string
  notice: Notice | null; changeSync: () => Promise<void>; chooseAccount: (account?: Account) => boolean
}

// The operation outlives either model page. A newer notice always owns the full second.
export function useSyncOperation(onChanged: () => void): ModelActions {
  const lock = useRef(false)
  const [activity, setActivity] = useState("")
  const [feedback, setFeedback] = useState<Notice | null>(null)
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => {
      try { setFeedback(current => current === feedback ? null : current) }
      catch (error) { console.warn("清除模型图反馈失败", error) }
    }, 2_200)
    return () => clearTimeout(timer)
  }, [feedback])

  async function changeSync() {
    if (lock.current) return
    lock.current = true
    setFeedback(null)
    let before: boolean | undefined
    let count: number | undefined
    try {
      before = credentialSyncEnabled()
      count = accounts().length
      const status = before ? "正在关闭云备份" : "正在开启云备份"
      setActivity(status)
      await setCredentialSyncEnabled(!before, (completed, total) => setActivity(`${status} · ${completed}/${total}`))
      setFeedback({ text: before ? "云备份已关闭" : "云备份已开启", tone: before ? "muted" : "blue" })
    } catch (error) {
      setFeedback({ text: `云备份失败 · ${error instanceof Error ? error.message : String(error)}`, tone: "red" })
    } finally {
      lock.current = false
      setActivity("")
      try { if (before !== undefined && (credentialSyncEnabled() !== before || accounts().length !== count)) onChanged() }
      catch (error) { console.warn("刷新备份状态失败", error) }
    }
  }

  function chooseAccount(account?: Account) {
    if (lock.current) return false
    try {
      if (account) {
        // Validate and save the chosen account before switching out of automatic mode.
        setFixedAccountUid(account.uid)
        if (accountRotationEnabled()) setAccountRotationEnabled(false)
        setFeedback({ text: `已固定：${account.nickname.trim() || account.uid}`, tone: "blue" })
      } else {
        if (!accountRotationEnabled()) setAccountRotationEnabled(true)
        setFeedback({ text: "已开启自动轮询", tone: "green" })
      }
      onChanged()
      return true
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "账号切换失败", tone: "red" })
      return false
    }
  }

  return {
    busy: !!activity, cloudSync: credentialSyncEnabled(), rotation: accountRotationEnabled(), fixedUid: fixedAccountUid(),
    notice: activity ? { text: activity, tone: "blue" } : feedback, changeSync, chooseAccount,
  }
}
