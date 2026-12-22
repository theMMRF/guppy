import headerParser from '../headerParser';

test('cookie works, bearer wins, malformed header never falls back', () => {
  expect(headerParser.parseJWT({ headers: { cookie: 'access_token=cookie' } })).toBe('cookie');
  expect(headerParser.parseJWT({ headers: { authorization: 'Bearer header', cookie: 'access_token=cookie' } })).toBe('header');
  expect(headerParser.parseJWT({ headers: { authorization: 'Basic bad', cookie: 'access_token=cookie' } })).toBeNull();
});
