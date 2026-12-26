export type ApiSuccessResponse<T> = {
  success: true;
  message: string;
  data: T;
};

export function sendSuccess<T>(data: T, message = "OK"): ApiSuccessResponse<T> {
  return { success: true, message, data };
}