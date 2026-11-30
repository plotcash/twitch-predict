import { predictionSchema, type Prediction } from './prediction.js';
export function parseTwitchPrediction(input: unknown, channel: string): Prediction {
  if (typeof input !== 'object' || !input) throw new Error('Predicción inválida de Twitch');
  const data = input as Record<string, unknown>;
  const winner = data.winningOutcome as { id?: string } | null;
  return predictionSchema.parse({ ...data, channel: channel.toLowerCase(), winningOutcomeId: winner?.id ?? data.winningOutcomeId ?? null });
}
