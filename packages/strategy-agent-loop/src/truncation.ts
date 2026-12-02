const plain = (text: string) => (text.match(/\p{L}{2,}/gu) ?? []).join('');

const tail = 80;

export const endsAsCut = (answer: string, cut: string) => {
  const end = plain(cut).slice(-tail);
  return end.length > 0 && plain(answer).endsWith(end);
};
