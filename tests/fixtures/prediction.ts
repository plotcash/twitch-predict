import type {Prediction} from '../../src/prediction.js';
export function demoPrediction(): Prediction { return { id: `demo-${crypto.randomUUID()}`, channel: 'demo_streamer', title: '¿Gana la próxima partida?', status: 'ACTIVE', createdAt: new Date().toISOString(), predictionWindowSeconds: 1800, outcomes: [{ id: 'victory', title: 'Gana' }, { id: 'defeat', title: 'Pierde' }] }; }
