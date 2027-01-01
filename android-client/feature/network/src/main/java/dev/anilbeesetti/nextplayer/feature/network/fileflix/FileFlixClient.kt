package dev.anilbeesetti.nextplayer.feature.network.fileflix

import java.io.IOException
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.koin.core.annotation.Single

@Single
class FileFlixClient(
    private val okHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(
            10,
            TimeUnit.SECONDS,
        )
        .readTimeout(
            35,
            TimeUnit.SECONDS,
        )
        .build(),
) {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    companion object {
        fun urlEncode(value: String): String = URLEncoder.encode(
            value,
            StandardCharsets.UTF_8.name(),
        ).replace(
            "+",
            "%20",
        )

        fun normalizeUrl(raw: String): String {
            var url = raw.trim()
            if (url.isEmpty()) return ""
            val hasScheme = url.contains("://")
            if (hasScheme) {
                val scheme = url.substringBefore("://").lowercase()
                if (scheme != "http" && scheme != "https") {
                    return url.trimEnd('/')
                }
            } else {
                url = "http://$url"
            }
            val parsed = url.toHttpUrlOrNull() ?: return url.trimEnd('/')
            return parsed.newBuilder()
                .query(null)
                .fragment(null)
                .build()
                .toString()
                .trimEnd('/')
        }

        fun isValidUrl(raw: String): Boolean {
            val normalized = normalizeUrl(raw)
            if (normalized.isEmpty()) return false
            val parsed = normalized.toHttpUrlOrNull() ?: return false
            return (parsed.scheme == "http" || parsed.scheme == "https") && parsed.host.isNotBlank()
        }
    }

    private fun buildRequest(baseUrl: String, endpoint: String): Result<Request> {
        val root = normalizeUrl(baseUrl)
        if (!isValidUrl(root)) {
            return Result.failure(IllegalArgumentException("Invalid URL format"))
        }
        return try {
            Result.success(
                Request.Builder()
                    .url("$root$endpoint")
                    .get()
                    .build(),
            )
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun validateServer(baseUrl: String): Result<FileFlixConfigResponse> =
        withContext(Dispatchers.IO) {
            val request = buildRequest(baseUrl, "/api/config").getOrElse {
                return@withContext Result.failure(it)
            }
            try {
                okHttpClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        return@withContext Result.failure(
                            IOException("Server returned HTTP ${response.code}"),
                        )
                    }
                    val body = response.body?.string().orEmpty()
                    val config = json.decodeFromString<FileFlixConfigResponse>(body)
                    Result.success(config)
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }

    suspend fun browse(baseUrl: String, dir: String = ""): Result<FileFlixBrowseResponse> =
        withContext(Dispatchers.IO) {
            val encodedDir = urlEncode(dir)
            val endpoint = if (dir.isEmpty()) "/api/browse" else "/api/browse?dir=$encodedDir"
            val request = buildRequest(baseUrl, endpoint).getOrElse {
                return@withContext Result.failure(it)
            }
            try {
                okHttpClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        return@withContext Result.failure(
                            IOException("HTTP ${response.code} loading folder"),
                        )
                    }
                    val body = response.body?.string().orEmpty()
                    val browseResp = json.decodeFromString<FileFlixBrowseResponse>(body)
                    Result.success(browseResp)
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }

    suspend fun search(baseUrl: String, query: String): Result<FileFlixSearchResponse> =
        withContext(Dispatchers.IO) {
            val encodedQ = urlEncode(query.trim())
            val request = buildRequest(baseUrl, "/api/search?q=$encodedQ").getOrElse {
                return@withContext Result.failure(it)
            }
            try {
                okHttpClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        return@withContext Result.failure(
                            IOException("HTTP ${response.code} searching"),
                        )
                    }
                    val body = response.body?.string().orEmpty()
                    val searchResp = json.decodeFromString<FileFlixSearchResponse>(body)
                    Result.success(searchResp)
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }

    suspend fun getMeta(baseUrl: String, path: String): Result<FileFlixMetaResponse> =
        withContext(Dispatchers.IO) {
            val encodedPath = urlEncode(path)
            val request = buildRequest(baseUrl, "/api/meta?path=$encodedPath").getOrElse {
                return@withContext Result.failure(it)
            }
            try {
                okHttpClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        return@withContext Result.failure(
                            IOException("HTTP ${response.code} getting metadata"),
                        )
                    }
                    val body = response.body?.string().orEmpty()
                    val metaResp = json.decodeFromString<FileFlixMetaResponse>(body)
                    Result.success(metaResp)
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }

    suspend fun getPoster(baseUrl: String, name: String): Result<FileFlixPosterResponse> =
        withContext(Dispatchers.IO) {
            val encodedName = urlEncode(name)
            val request = buildRequest(baseUrl, "/api/poster?name=$encodedName").getOrElse {
                return@withContext Result.failure(it)
            }
            try {
                okHttpClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        return@withContext Result.failure(
                            IOException("HTTP ${response.code} getting poster"),
                        )
                    }
                    val body = response.body?.string().orEmpty()
                    val posterResp = json.decodeFromString<FileFlixPosterResponse>(body)
                    Result.success(posterResp)
                }
            } catch (e: Exception) {
                Result.failure(e)
            }
        }

    fun buildStreamUrl(baseUrl: String, rel: String): String {
        val root = normalizeUrl(baseUrl)
        return "$root/api/stream?path=${urlEncode(rel)}"
    }

    fun buildThumbUrl(baseUrl: String, rel: String, mtimeMs: Long? = null): String {
        val root = normalizeUrl(baseUrl)
        val mtParam = if (mtimeMs != null && mtimeMs > 0) "&mt=$mtimeMs" else ""
        return "$root/api/thumb?path=${urlEncode(rel)}$mtParam"
    }

    fun buildSubtitleUrl(
        baseUrl: String,
        rel: String,
        index: Int? = null,
        srtRel: String? = null,
    ): String {
        val root = normalizeUrl(baseUrl)
        return if (!srtRel.isNullOrBlank()) {
            "$root/api/subtitle?srt=${urlEncode(srtRel)}"
        } else {
            "$root/api/subtitle?path=${urlEncode(rel)}&idx=${index ?: 0}"
        }
    }
}
