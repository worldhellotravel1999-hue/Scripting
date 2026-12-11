import { Script } from "scripting"
import { previousMessages, rememberResponse, responsesFromChat, ResponsesStream, toChatRequest } from "../local/responses"

// scripting-ts run tests/responses-tools.ts
function equal(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(label)
}

const model = "test"
const user = { role: "user", content: "查两项" }
const calls = [1, 2].map(n => ({ id: `call_${n}`, type: "function", function: { name: "lookup", arguments: JSON.stringify({ n }) } }))
const assistant = { role: "assistant", content: "我来查一下", tool_calls: calls }
const outputs = [2, 1].map(n => ({ type: "function_call_output", call_id: `call_${n}`, output: `结果 ${n}` }))
const results = outputs.map(item => ({ role: "tool", tool_call_id: item.call_id, content: item.output }))
const expected = [user, assistant, ...results]

// 重放网关自己的非流式 output：同一条回答被拆成一段文字和两个 function_call。
const chat = { choices: [{ message: assistant }] }
const response = responsesFromChat(chat, model)
const replay = [user, ...response.output as unknown[], ...outputs]
equal("完整历史应保留助手文本、两个调用及各自的结果", toChatRequest({ model, input: replay }).chat.messages, expected)

// 工具结果结束了上一组调用，之后的调用必须拥有独立的 assistant 消息。
const nextCall = { type: "function_call", call_id: "call_3", name: "next", arguments: "{}" }
const nextAssistant = { role: "assistant", content: null, tool_calls: [{ id: "call_3", type: "function", function: { name: "next", arguments: "{}" } }] }
equal("工具结果后的新调用应单独成组", toChatRequest({ model, input: [...replay, nextCall] }).chat.messages, [...expected, nextAssistant])

// 仅续传工具结果时，流式和非流式两种历史应还原为相同的消息。
rememberResponse(String(response.id), [user], chat)
equal("非流式历史续接", toChatRequest({ model, input: outputs }, previousMessages(String(response.id))).chat.messages, expected)
const stream = new ResponsesStream(model, [user])
stream.start()
stream.delta({ choices: [{ delta: { content: assistant.content } }] })
stream.delta({ choices: [{ delta: { tool_calls: calls.map((call, index) => ({ ...call, index })) } }] })
stream.finish()
equal("流式历史续接", toChatRequest({ model, input: outputs }, previousMessages(stream.responseId)).chat.messages, expected)

// 同文的普通 system input 也属于对话历史，不能按角色或文本过滤 instructions。
const systemInput = { role: "system", content: "同文指令" }
const developerInput = { role: "developer", content: "保留开发者消息" }
const developerMessage = { ...developerInput, role: "system" }
const reply = { role: "assistant", content: "已回答" }
const currentInstructions = { role: "system", content: "仅本轮生效" }
const firstInput = [systemInput, developerMessage, user]

for (const isStream of [false, true]) {
  const label = isStream ? "流式" : "非流式"
  const save = ({ historyMessages }: ReturnType<typeof toChatRequest>) => {
    if (isStream) {
      const encoder = new ResponsesStream(model, historyMessages)
      encoder.start()
      encoder.delta({ choices: [{ delta: { content: reply.content } }] })
      encoder.finish()
      return encoder.responseId
    }
    const result = { choices: [{ message: reply }] }
    const id = String(responsesFromChat(result, model).id)
    rememberResponse(id, historyMessages, result)
    return id
  }

  const first = toChatRequest({ model, stream: isStream, instructions: systemInput.content, input: [systemInput, developerInput, user] })
  equal(`${label}首轮仅注入一次顶层 instructions，且保留同文 system input`, first.chat.messages, [systemInput, ...firstInput])
  const firstId = save(first)

  const second = toChatRequest({ model, stream: isStream, instructions: currentInstructions.content, input: [user] }, previousMessages(firstId))
  const secondInput = [...firstInput, reply, user]
  equal(`${label}续接只使用当前指令并保留重复输入`, second.chat.messages, [currentInstructions, ...secondInput])
  const secondId = save(second)

  const third = toChatRequest({ model, stream: isStream, input: "继续" }, previousMessages(secondId))
  equal(`${label}省略 instructions 时不继承任何历史顶层指令`, third.chat.messages, [...secondInput, reply, { role: "user", content: "继续" }])
}

const cached = toChatRequest({ model, input: "继续", prompt_cache_key: "session-cache", conversation_id: "session-id" }).chat
equal("保留缓存与会话标识", [cached.prompt_cache_key, cached.conversation_id], ["session-cache", "session-id"])
equal("缺失用量不是零", responsesFromChat(chat, model).usage, null)
equal("缺少核心用量不能凑成合法对象", responsesFromChat({ ...chat, usage: { total_tokens: 10 } }, model).usage, null)
equal("保留显式零用量", responsesFromChat({ ...chat, usage: { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } } }, model).usage,
  { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } })
equal("用量结构保留协议所需明细", responsesFromChat({ ...chat, usage: { prompt_tokens: 8, completion_tokens: 2 } }, model).usage,
  { input_tokens: 8, output_tokens: 2, total_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } })

Script.exit("通过：完整历史重放、工具消息分组、流式与非流式工具续接、多轮 instructions 隔离、缓存键及用量")
