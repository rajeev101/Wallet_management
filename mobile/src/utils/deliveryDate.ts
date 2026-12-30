export function deliveryDateTime(value: string) {
  return `${new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`;
}

export function deliveryDate(value: string) {
  return new Date(value).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
  });
}
