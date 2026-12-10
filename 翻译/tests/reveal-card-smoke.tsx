import { Script, ScrollView, Text, VStack, useEffect } from "scripting"
import { TranslationCard } from "../views/translation-card"

// App Store 译文卡真路径：readOnly + flat + revealTranslation。
// 长文本（> TYPEWRITER_LIMIT）整段到位，短文本逐字渐显；两张都不能崩。
const LONG = "这是一段很长的应用更新说明，用来验证长译文不再逐字回吐。".repeat(6)
const SHORT = "短句译文逐字浮现"

export default function RevealCardSmoke() {
  useEffect(() => {
    const timer = setTimeout(() => Script.exit(`PASS: rendered long(${LONG.length}) and short(${SHORT.length}) reveal cards`), 900)
    return () => clearTimeout(timer)
  }, [])
  return (
    <ScrollView>
      <VStack alignment="leading" spacing={12} padding={16} frame={{ maxWidth: "infinity", alignment: "leading" }}>
        <Text font="caption" foregroundStyle="secondaryLabel">长译文（应整段显示，无逐字重排）</Text>
        <TranslationCard
          id="smoke-long"
          flat
          readOnly
          revealTranslation
          translationOnly
          sourceLanguage="en"
          targetLanguages={["zh-Hans"]}
          initialText={LONG}
          translationEnabled={false}
          initialResults={[{ languageCode: "zh-Hans", text: LONG, error: "", loading: false }]}
        />
        <Text font="caption" foregroundStyle="secondaryLabel">短译文（应逐字渐显）</Text>
        <TranslationCard
          id="smoke-short"
          flat
          readOnly
          revealTranslation
          translationOnly
          sourceLanguage="en"
          targetLanguages={["zh-Hans"]}
          initialText={SHORT}
          translationEnabled={false}
          initialResults={[{ languageCode: "zh-Hans", text: SHORT, error: "", loading: false }]}
        />
      </VStack>
    </ScrollView>
  )
}
