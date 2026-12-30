import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, MicOff } from 'lucide-react';
import type { AIProviderId, VoiceMode } from '@shared/types';

interface Props {
  voiceMode: VoiceMode;
  language: string;
  aiProvider: AIProviderId;
  hasApiKey: boolean;
  disabled?: boolean;
  onTranscriptReady: (text: string, sourceLabel: string) => void;
  onError: (msg: string) => void;
}

export const VoiceButton: React.FC<Props> = ({
  voiceMode,
  language,
  aiProvider,
  hasApiKey,
  disabled,
  onTranscriptReady,
  onError,
}) => {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  const timerRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const speechRef = useRef<SpeechRecognitionInstance | null>(null);
  const speechTranscriptRef = useRef('');

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      try {
        speechRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const stopTimer = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setElapsedSec(0);
  };

  const canUseWhisper =
    (aiProvider === 'openai' && hasApiKey) || aiProvider === 'custom';

  const startRecording = async () => {
    if (disabled || recording || transcribing) return;
    onError('');

    const useWhisper =
      voiceMode === 'whisper' || (voiceMode === 'auto' && canUseWhisper);

    if (useWhisper) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = stream;
        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : 'audio/webm';
        const recorder = new MediaRecorder(stream, { mimeType });
        chunksRef.current = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunksRef.current.push(ev.data);
        };
        recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
          stopTimer();
          setRecording(false);
          const blob = new Blob(chunksRef.current, { type: mimeType });
          if (blob.size < 250) {
            onError('Recording too short. Hold the button while speaking.');
            return;
          }
          setTranscribing(true);
          try {
            const buffer = await blob.arrayBuffer();
            const bytes = new Uint8Array(buffer);
            let binary = '';
            for (let i = 0; i < bytes.length; i++) {
              binary += String.fromCharCode(bytes[i]);
            }
            const audioBase64 = btoa(binary);
            const result = await window.ambala.transcribeAudio({
              audioBase64,
              mimeType,
              language,
            });
            if (result.ok && result.text) {
              onTranscriptReady(result.text, result.provider || 'Whisper');
            } else {
              onError(result.error || 'Could not transcribe voice input.');
            }
          } catch (err) {
            onError(err instanceof Error ? err.message : 'Transcription failed.');
          } finally {
            setTranscribing(false);
          }
        };

        recorder.start();
        recorderRef.current = recorder;
        setRecording(true);
        timerRef.current = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
        return;
      } catch (err) {
        onError(
          err instanceof Error
            ? `Microphone access failed: ${err.message}`
            : 'Could not access microphone.',
        );
        return;
      }
    }

    // Browser Speech Recognition fallback
    const SpeechCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechCtor) {
      onError(
        'Speech recognition is unavailable in this Electron build. Configure an OpenAI (or OpenAI-compatible) API key in Settings to enable Whisper push-to-talk transcription.',
      );
      return;
    }

    try {
      const recognition = new SpeechCtor();
      recognition.lang = language || 'en-US';
      recognition.interimResults = true;
      recognition.continuous = true;
      speechTranscriptRef.current = '';

      recognition.onresult = (event) => {
        let combined = '';
        for (let i = 0; i < event.results.length; i++) {
          combined += event.results[i][0].transcript + ' ';
        }
        speechTranscriptRef.current = combined.trim();
      };

      recognition.onerror = (event) => {
        stopTimer();
        setRecording(false);
        onError(
          event.error === 'network'
            ? 'Browser speech service unavailable offline in Electron. Add an OpenAI API key in Settings to use Whisper push-to-talk transcription.'
            : `Voice recognition error: ${event.error}`,
        );
      };

      recognition.onend = () => {
        stopTimer();
        setRecording(false);
        const text = speechTranscriptRef.current.trim();
        if (text) {
          onTranscriptReady(text, 'Browser Speech');
        }
      };

      speechRef.current = recognition;
      recognition.start();
      setRecording(true);
      timerRef.current = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not start speech recognition.');
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
      recorderRef.current = null;
    }
    if (speechRef.current) {
      try {
        speechRef.current.stop();
      } catch {
        // ignore
      }
      speechRef.current = null;
    }
  };

  const toggleRecording = () => {
    if (recording) {
      stopRecording();
    } else {
      startRecording();
    }
  };

  return (
    <button
      type="button"
      className={`ptt-btn ${recording ? 'recording' : ''}`}
      disabled={disabled || transcribing}
      onClick={toggleRecording}
      title="Click to start/stop push-to-talk recording. Transcript is always shown for review before running."
    >
      {transcribing ? (
        <>
          <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
          <span>Transcribing...</span>
        </>
      ) : recording ? (
        <>
          <MicOff size={15} />
          <span>Stop ({elapsedSec}s)</span>
        </>
      ) : (
        <>
          <Mic size={15} />
          <span>Push to Talk</span>
        </>
      )}
    </button>
  );
};
