package dev.skelp.nota

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody
import org.schabi.newpipe.extractor.MediaFormat
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.downloader.Response
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException
import org.schabi.newpipe.extractor.stream.AudioStream
import org.schabi.newpipe.extractor.stream.DeliveryMethod
import org.schabi.newpipe.extractor.stream.StreamInfo
import java.util.concurrent.TimeUnit

/**
 * Resolves a playable YouTube audio URL on Android with NewPipeExtractor
 * (the library behind NewPipe), which keeps up with YouTube's protections.
 */
@InvokeArg
class ResolveArgs {
    var videoId: String = ""
}

private const val BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0"

private val http: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .build()

/** HTTP transport NewPipeExtractor uses for its requests. */
private object NpDownloader : Downloader() {
    override fun execute(request: Request): Response {
        val data = request.dataToSend()
        val body = data?.toRequestBody()
        val builder = okhttp3.Request.Builder()
            .url(request.url())
            .method(request.httpMethod(), body)
            .header("User-Agent", BROWSER_UA)
        for ((name, values) in request.headers()) {
            builder.removeHeader(name)
            for (v in values) builder.addHeader(name, v)
        }
        http.newCall(builder.build()).execute().use { resp ->
            if (resp.code == 429) throw ReCaptchaException("reCaptcha Challenge requested", request.url())
            return Response(
                resp.code,
                resp.message,
                resp.headers.toMultimap(),
                resp.body?.string(),
                resp.request.url.toString(),
            )
        }
    }
}

@Volatile
private var initialised = false

@TauriPlugin
class YtResolverPlugin(private val activity: Activity) : Plugin(activity) {

    /** Fetches the first bytes to make sure the URL really plays with this User-Agent. */
    private fun playable(url: String, ua: String): Boolean = try {
        val req = okhttp3.Request.Builder().url(url).header("Range", "bytes=0-1023").header("User-Agent", ua).build()
        http.newCall(req).execute().use { it.isSuccessful }
    } catch (e: Exception) {
        false
    }

    @Command
    fun resolve(invoke: Invoke) {
        val args = invoke.parseArgs(ResolveArgs::class.java)
        Thread {
            try {
                if (!initialised) {
                    synchronized(this) {
                        if (!initialised) {
                            NewPipe.init(NpDownloader)
                            initialised = true
                        }
                    }
                }
                val info = StreamInfo.getInfo(ServiceList.YouTube, "https://www.youtube.com/watch?v=${args.videoId}")
                val candidates: List<AudioStream> = info.audioStreams
                    .filter { it.isUrl && it.deliveryMethod == DeliveryMethod.PROGRESSIVE_HTTP }
                    // m4a first (plays everywhere), then by bitrate
                    .sortedWith(compareBy<AudioStream>({ if (it.format == MediaFormat.M4A) 0 else 1 }, { -it.averageBitrate }))
                val uas = listOf(
                    BROWSER_UA,
                    "com.google.android.youtube/19.44.38 (Linux; U; Android 14) gzip",
                    "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
                )
                for (s in candidates.take(3)) {
                    val url = s.content
                    for (ua in uas) {
                        if (playable(url, ua)) {
                            val ret = JSObject()
                            ret.put("url", url)
                            ret.put("userAgent", ua)
                            ret.put("ext", if (s.format == MediaFormat.M4A) "m4a" else "webm")
                            invoke.resolve(ret)
                            return@Thread
                        }
                    }
                }
                invoke.reject(if (candidates.isEmpty()) "NewPipe: нет аудиопотоков" else "NewPipe: потоки не открываются")
            } catch (e: Exception) {
                invoke.reject("NewPipe: ${e.javaClass.simpleName}: ${e.message}")
            }
        }.start()
    }
}
