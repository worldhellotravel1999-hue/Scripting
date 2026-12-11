import { Script } from "scripting"
import { createSharedRefresh } from "../ui/sharedRefresh"

function check(value: boolean, message: string) { if (!value) throw new Error(message) }
async function main() {
  let calls = 0
  const resolvers: ((value: number) => void)[] = []
  const coordinator = createSharedRefresh<number>(() => { calls++; return new Promise(resolve => resolvers.push(resolve)) })
  const first = coordinator.refresh("synthetic")
  const same = coordinator.refresh("synthetic")
  const fresh = coordinator.afterMutation("synthetic")
  await Promise.resolve()
  check(first === same && calls === 1, "并发读取应共享一个请求")
  resolvers[0](10)
  check(await first === 10 && await same === 10, "共享请求结果应一致")
  await Promise.resolve()
  check(calls === 2, "写后刷新应等待旧请求并发起新读取")
  resolvers[1](20)
  check(await fresh === 20, "写后刷新应得到新结果")
  const retry = coordinator.refresh("synthetic")
  await Promise.resolve()
  check(calls === 3, "完成后应允许重新读取")
  resolvers[2](30)
  check(await retry === 30, "新请求应正确完成")
  Script.exit("通过：共享并发读取、写后新读取及完成后重试；无账号或网络操作。")
}
void main().catch(error => Script.exit(String(error)))
