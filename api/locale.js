export default function locale(request, response) {
  const language = request.headers['x-vercel-ip-country'] === 'CN' ? 'zh' : 'en';
  response.setHeader('Cache-Control', 'private, no-store');
  return response.status(200).json({ language });
}
