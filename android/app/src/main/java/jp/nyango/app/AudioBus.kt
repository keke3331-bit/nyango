package jp.nyango.app

/** 録音サービス → 画面（WebView）への音声の受け渡し口 */
object AudioBus {
    /** 16kHz・モノラル・16bit の音声を Base64 にしたもの */
    @Volatile var onChunk: ((String) -> Unit)? = null
    /** 聞き取りが止まったとき（通知の「停止」、マイクの失敗など） */
    @Volatile var onStopped: ((String) -> Unit)? = null
    @Volatile var running = false
}
