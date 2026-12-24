/** Turns voice notes into text with Groq Whisper, or with Gemini when only that key is set. */
const { PROVIDERS } = require('../../config/providers');

class VoiceService {
    isAvailable() { return !!(process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY); }

    async transcribe(buffer, fileName = 'audio.ogg', mimeType = 'audio/ogg') {
        if (process.env.GROQ_API_KEY) return this.withGroq(buffer, fileName, mimeType);
        if (process.env.GEMINI_API_KEY) return this.withGemini(buffer, mimeType);
        throw new Error('Voice notes need a GROQ_API_KEY or GEMINI_API_KEY.');
    }

    async withGroq(buffer, fileName, mimeType) {
        const form = new FormData();
        form.append('file', new Blob([buffer], { type: mimeType }), fileName.replace(/\.oga$/, '.ogg'));
        form.append('model', 'whisper-large-v3-turbo');
        const res = await fetch(`${PROVIDERS.groq.baseUrl}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` }, body: form, signal: AbortSignal.timeout(60000) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error?.message || `Groq answered ${res.status}`);
        return data.text.trim();
    }

    async withGemini(buffer, mimeType) {
        const { defaultModel } = PROVIDERS.gemini;
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${defaultModel}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
            body: JSON.stringify({ contents: [{ parts: [{ text: 'Write down exactly what is said in this recording, in the language spoken. Reply with the transcript only.' }, { inline_data: { mime_type: mimeType.split(';')[0], data: buffer.toString('base64') } }] }] }),
            signal: AbortSignal.timeout(60000),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error?.message || `Gemini answered ${res.status}`);
        return (data.candidates?.[0]?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
    }
}

module.exports = new VoiceService();
