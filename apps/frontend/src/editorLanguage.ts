const languageByExtension: Record<string,string> = {
  php:'php', phtml:'php', html:'html', htm:'html', css:'css', scss:'scss', less:'less',
  js:'javascript', mjs:'javascript', cjs:'javascript', jsx:'javascript',
  ts:'typescript', tsx:'typescript', json:'json', jsonc:'jsonc', md:'markdown',
  yml:'yaml', yaml:'yaml', xml:'xml', svg:'xml', sql:'sql', sh:'shell', bash:'shell',
};

export function languageForFile(path:string):string {
  const extension=path.split('/').pop()?.split('.').pop()?.toLowerCase()??'';
  return languageByExtension[extension]??'plaintext';
}
