import type { VoiceTranscriptionResult } from '../../shared/types';
import type { SettingsStore } from '../config/store';
import type { SecretVault } from '../security/vault';

/**
 * Transcribes recorded push-to-talk audio in the main process so API keys
 * never leave the secure vault or reach the renderer.
 * Supports OpenAI Whisper (gpt-4o-mini-transcribe / whisper-1) and Custom
 * OpenAI-compatible transcription endpoints.
 */
export async function transcribeAudioBuffer(
  payload: { audioBase64: string; mimeType: string; language: string },
  store: SettingsStore,
  vault: SecretVault,
): Promise<VoiceTranscriptionResult> {
  const settings = store.get();
  const apiKey = vault.getSecret('aiApiKey');

  if (settings.aiProvider !== 'openai' && settings.aiProvider !== 'custom') {
    return {
      ok: false,
      error:
        'Cloud audio transcription requires OpenAI or a Custom OpenAI-compatible endpoint. Switch voice mode to Browser Speech or configure OpenAI in Settings.',
    };
  }

  if (!apiKey && settings.aiProvider === 'openai') {
    return {
      ok: false,
      error: 'No AI API key configured. Add your OpenAI API key in Settings to use Whisper transcription.',
    };
  }

  const baseUrl =
    settings.aiProvider === 'custom' && settings.aiBaseUrl
      ? settings.aiBaseUrl.replace(/\/+$/, '')
      : 'https://api.openai.com/v1';

  const endpoint = `${baseUrl}/audio/transcriptions`;
  const audioBytes = Buffer.from(payload.audioBase64, 'base64');
  if (audioBytes.length < 200) {
    return { ok: false, error: 'Recording was too short or empty.' };
  }

  const ext = payload.mimeType.includes('ogg')
    ? 'ogg'
    : payload.mimeType.includes('mp4')
      ? 'm4a'
      : 'webm';

  const form = new FormData();
  const blob = new Blob([audioBytes], { type: payload.mimeType || 'audio/webm' });
  form.append('file', blob, `ambala-voice.${ext}`);
  form.append('model', 'whisper-1');
  if (payload.language) {
    form.append('language', payload.language.split('-')[0]);
  }

  const headers: Record<string, string> = {};
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: form,
    });
    if (!res.ok) {
      const errText = await res.text();
      return {
        ok: false,
        error: `Transcription request failed (HTTP ${res.status}): ${errText.slice(0, 240)}`,
      };
    }
    const data = (await res.json()) as { text?: string };
    const text = (data.text ?? '').trim();
    if (!text) {
      return { ok: false, error: 'No speech was detected in the recording.' };
    }
    return {
      ok: true,
      text,
      provider: settings.aiProvider === 'custom' ? 'Custom Whisper Endpoint' : 'OpenAI Whisper',
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Audio transcription failed.',
    };
  }
}
