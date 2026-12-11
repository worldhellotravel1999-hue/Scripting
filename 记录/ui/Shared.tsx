import { HStack, ProgressView, Text, VStack } from "scripting"
import { ActionButton } from "./ActionControls"
import { palette } from "./DashboardTheme"
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export function Hint({ children }: { children: string }) { return <Text font="footnote" foregroundStyle={palette.muted}>{children}</Text> }
export function Busy({ text = "正在加载…" }: { text?: string }) {
  return <HStack spacing={8}><ProgressView tint={palette.green} /><Hint>{text}</Hint></HStack>
}
export function Failure({ error, retry }: { error: string; retry?: () => void }) {
  return <VStack alignment="leading" spacing={8}><Text foregroundStyle={palette.red}>{error}</Text>{retry && <ActionButton title="重试" icon="arrow.clockwise" accent="green" action={retry} />}</VStack>
}
export async function alertError(error: unknown) { await Dialog.alert({ message: message(error) }) }
