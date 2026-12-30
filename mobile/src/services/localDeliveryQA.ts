export function localDeliveryQA(url: string) {
  return process.env.EXPO_PUBLIC_DP_LOCAL_QA === 'true' && url === 'http://127.0.0.1:15059/api/v1';
}
