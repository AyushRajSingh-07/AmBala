/// <reference types="vite/client" />
import type { AmbalaAPI } from '@shared/types';

declare global {
  interface Window {
    ambala: AmbalaAPI;
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  }

  interface SpeechRecognitionInstance {
    lang: string;
    interimResults: boolean;
    continuous: boolean;
    onresult: ((event: SpeechRecognitionEventLike) => void) | null;
    onerror: ((event: { error: string }) => void) | null;
    onend: (() => void) | null;
    start(): void;
    stop(): void;
  }

  interface SpeechRecognitionEventLike {
    results: ArrayLike<{
      isFinal: boolean;
      0: { transcript: string };
    }>;
  }
}

export {};
