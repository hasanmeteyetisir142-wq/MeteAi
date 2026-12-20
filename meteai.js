export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": "https://meteai.vercel.app",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };
    const json = (data, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
    });
    const imageResponse = (base64) => {
      const binary = atob(base64);
      const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
      return new Response(bytes, {
        status: 200,
        headers: { ...cors, "Content-Type": "image/jpeg", "Cache-Control": "no-store" }
      });
    };

    // Cloudflare günlük kotası dolarsa yalnızca normal görsel üretiminde ücretsiz Pollinations yedeğine geç.
    // Classic uç noktanın sınırı IP başına 45 saniyede bir görseldir.
    async function pollinationsImage(prompt) {
      const endpoint = "https://image.pollinations.ai/prompt/" +
        encodeURIComponent(prompt) + "?width=768&height=768";
      // Pollinations ücretsiz uç noktası IP başına yaklaşık 45 saniyede bir görsel verir.
      // Sınır doluysa Retry-After kadar bekle ve otomatik olarak yalnızca bir kez yeniden dene.
      let response = await fetch(endpoint, {
        method: "GET",
        headers: { "Accept": "image/*" },
        signal: AbortSignal.timeout(180000)
      });
      if (response.status === 402 || response.status === 429) {
        const retryHeader = Number(response.headers.get("retry-after") || 45);
        const waitMs = Math.min(60000, Math.max(1000, retryHeader * 1000 + 1000));
        await new Promise(resolve => setTimeout(resolve, waitMs));
        response = await fetch(endpoint, {
          method: "GET",
          headers: { "Accept": "image/*" },
          signal: AbortSignal.timeout(180000)
        });
      }

      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (!response.ok || !contentType.startsWith("image/")) {
        let detail = "";
        try {
          const data = await response.json();
          detail = data.error?.message || data.error || data.message || data.code || "";
        } catch (_) {
          try { detail = (await response.text()).slice(0, 300); } catch (_) {}
        }
        const retryAfter = response.headers.get("retry-after");
        if (response.status === 402 || response.status === 429 || detail.includes("FREE_LIMIT")) {
          throw new Error("Pollinations ücretsiz görsel sınırına ulaşıldı." +
            (retryAfter ? " Yaklaşık " + retryAfter + " saniye sonra tekrar deneyebilirsin." : " Biraz sonra tekrar dene."));
        }
        throw new Error(detail || "Ücretsiz yedek görsel servisi şu anda yanıt vermiyor.");
      }

      return new Response(await response.arrayBuffer(), {
        status: 200,
        headers: {
          ...cors,
          "Content-Type": contentType,
          "Cache-Control": "no-store",
          "X-Image-Provider": "Pollinations"
        }
      });
    }

    function isDailyQuotaError(error) {
      const message = String(error?.message || error || "").toLowerCase();
      return message.includes("4006") || message.includes("used up your daily free allocation") ||
        message.includes("daily free allocation") || message.includes("neurons") ||
        message.includes("quota exceeded") || message.includes("daily limit");
    }

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return json({ name: "MeteAI API", status: "online", image_generation: Boolean(env.AI), image_editing: Boolean(env.AI) });
    }
    
    // Video görev durumu: Zhipu API anahtarı yalnızca Worker secret olarak tutulur.
    if (request.method === "GET" && url.pathname.startsWith("/v1/videos/tasks/")) {
      if (!env.ZHIPU_API_KEY) return json({ error: "ZHIPU_API_KEY Worker secret ayarlanmamış." }, 503);
      const taskId = url.pathname.slice("/v1/videos/tasks/".length);
      if (!taskId || taskId.length > 200) return json({ error: "Geçersiz video görev numarası." }, 400);
      try {
        const upstream = await fetch("https://open.bigmodel.cn/api/paas/v4/async-result/" + encodeURIComponent(taskId), {
          headers: { "Authorization": "Bearer " + env.ZHIPU_API_KEY }
        });
        const data = await upstream.json();
        return json(data, upstream.status);
      } catch (error) {
        return json({ error: error?.message || "Video durumu alınamadı." }, 502);
      }
    }

    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    // Public API access is protected by a Cloudflare Rate Limiting binding.
    // Configure RATE_LIMITER in Worker settings (20 requests / 60 seconds per IP).
    if (!env.RATE_LIMITER) {
      return json({ error: "API güvenlik sınırı henüz yapılandırılmadı. Lütfen daha sonra tekrar deneyin." }, 503);
    }
    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    const rate = await env.RATE_LIMITER.limit({ key: clientIp });
    if (!rate.success) {
      return json({ error: "Çok fazla istek gönderildi. Lütfen biraz bekleyip tekrar dene." }, 429);
    }

    
    if (url.pathname === "/v1/videos/generations") {
      if (!env.ZHIPU_API_KEY) return json({ error: "ZHIPU_API_KEY Worker secret ayarlanmamış." }, 503);
      try {
        const body = await request.json();
        const prompt = String(body.prompt || "").trim();
        const imageUrl = typeof body.image_url === "string" ? body.image_url : "";
        if (!prompt && !imageUrl) return json({ error: "Video açıklaması veya başlangıç görseli gerekli." }, 400);
        if (prompt.length > 512) return json({ error: "Video açıklaması en fazla 512 karakter olabilir." }, 400);
        if (imageUrl && (!imageUrl.startsWith("data:image/jpeg;base64,") && !imageUrl.startsWith("data:image/png;base64,") && !imageUrl.startsWith("data:image/jpg;base64,"))) {
          return json({ error: "Video için JPEG veya PNG görseli gerekli." }, 415);
        }
        if (imageUrl.length > 7_000_000) return json({ error: "Başlangıç görseli 5 MB sınırını aşıyor." }, 413);
        const payload = {
          model: "cogvideox-flash",
          prompt,
          quality: "speed",
          with_audio: false,
          watermark_enabled: true,
          ...(imageUrl ? { image_url: imageUrl } : {})
        };
        const upstream = await fetch("https://open.bigmodel.cn/api/paas/v4/videos/generations", {
          method: "POST",
          headers: {
            "Authorization": "Bearer " + env.ZHIPU_API_KEY,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });
        const data = await upstream.json();
        return json(data, upstream.status);
      } catch (error) {
        return json({ error: error?.message || "Video üretim isteği gönderilemedi." }, 502);
      }
    }

    if (url.pathname === "/v1/images/generations") {
      if (!env.AI) return json({ error: "Cloudflare Workers AI binding (AI) ayarlanmamış." }, 503);
      try {
        const body = await request.json();
        const prompt = String(body.prompt || "").trim();
        if (!prompt) return json({ error: "Görsel açıklaması gerekli." }, 400);
        try {
          const result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", { prompt, steps: 8 });
          if (!result?.image) throw new Error("Görsel modeli boş yanıt döndürdü.");
          return imageResponse(result.image);
        } catch (error) {
          if (isDailyQuotaError(error)) return await pollinationsImage(prompt);
          throw error;
        }
      } catch (error) {
        return json({ error: error?.message || "Görsel üretimi başarısız." }, 502);
      }
    }

    // Düzenleme: tarayıcıdan gelen önceki resmi referans alır ve aynı görsel üzerinde değişiklik yapar.
    if (url.pathname === "/v1/images/edits") {
      if (!env.AI) return json({ error: "Cloudflare Workers AI binding (AI) ayarlanmamış." }, 503);
      try {
        const body = await request.json();
        const prompt = String(body.prompt || "").trim();
        const imageBase64 = String(body.image || "").replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
        const mimeType = String(body.mimeType || "image/jpeg").toLowerCase();
        if (!prompt) return json({ error: "Düzenleme açıklaması gerekli." }, 400);
        if (!imageBase64) return json({ error: "Düzenlenecek önceki görsel gönderilmedi." }, 400);
        if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
          return json({ error: "Desteklenmeyen görsel biçimi. JPEG, PNG veya WebP kullan." }, 415);
        }
        if (imageBase64.length > 1_500_000) return json({ error: "Görsel çok büyük. Daha küçük bir görsel dene." }, 413);
        const binary = atob(imageBase64);
        const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
        const form = new FormData();
        form.append("prompt", prompt);
        form.append("input_image_0", new Blob([bytes], { type: mimeType }), "previous-image.jpg");
        form.append("width", "1024");
        form.append("height", "1024");
        const serialized = new Response(form);
        try {
          const result = await env.AI.run("@cf/black-forest-labs/flux-2-klein-4b", {
            multipart: {
              body: serialized.body,
              contentType: serialized.headers.get("content-type")
            }
          });
          if (!result?.image) throw new Error("Görsel düzenleme modeli boş yanıt döndürdü.");
          return imageResponse(result.image);
        } catch (error) {
          if (isDailyQuotaError(error)) {
            throw new Error("Cloudflare günlük görsel kotası doldu. Ücretsiz yedek servis mevcut fotoğraf düzenlemeyi desteklemediği için görseli değiştirmedim. Kota yenilendiğinde tekrar dene.");
          }
          throw error;
        }
      } catch (error) {
        return json({ error: error?.message || "Görsel düzenleme başarısız." }, 502);
      }
    }

    if (url.pathname === "/v1/chat/completions") {
      try {
        const body = await request.json();
        if (!env.GROQ_API_KEY) return json({ error: "GROQ_API_KEY Worker secret ayarlanmamış." }, 503);
        // Günlük model kotası dolarsa aynı Groq hesabındaki ayrı model kotasına geç.
        const requestedModel = body.model || "openai/gpt-oss-20b";
        const models = [...new Set([
          requestedModel,
          "openai/gpt-oss-120b",
          "qwen/qwen3.8-27b"
        ])];
        let upstream = null;
        let lastRateLimit = null;
        for (const model of models) {
          upstream = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              "Authorization": "Bearer " + env.GROQ_API_KEY,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model,
              messages: body.messages || [],
              temperature: body.temperature ?? 0.7,
              max_completion_tokens: body.max_completion_tokens || 1200
            })
          });
          if (upstream.status !== 429) break;
          lastRateLimit = upstream;
        }
        if (upstream?.status === 429) {
          const errorText = await upstream.text();
          return new Response(errorText || JSON.stringify({ error: "Groq modellerinin günlük istek sınırı doldu." }), {
            status: 429,
            headers: {
              ...cors,
              "Content-Type": "application/json; charset=utf-8",
              ...(upstream.headers.get("retry-after") ? { "Retry-After": upstream.headers.get("retry-after") } : {})
            }
          });
        }
        return new Response(upstream.body, {
          status: upstream.status,
          headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
        });
      } catch (error) {
        return json({ error: error?.message || "Sohbet isteği başarısız." }, 502);
      }
    }
    return json({ error: "Endpoint bulunamadı." }, 404);
  }
};
