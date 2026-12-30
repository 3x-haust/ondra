const LEAVING = 5_000;
let holds = 0;
let leavingUntil = 0;

export const restartHeld = () => holds > 0 || Date.now() < leavingUntil;

export const fileLeaving = () => void (leavingUntil = Date.now() + LEAVING);

export async function holdRestart<T>(work: Promise<T>): Promise<T> {
  holds++;
  try {
    return await work;
  } finally {
    holds--;
  }
}
