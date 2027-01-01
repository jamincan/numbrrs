/**
 * Which requests come from software rather than a person, by user agent. Its
 * own module with no imports, so the cache Worker can use the same pattern as
 * the origin: the Worker leaves bots out of the hits it reports, and the origin
 * leaves them out of what it counts.
 *
 * At this app's scale crawlers comfortably outnumber people, so an unfiltered
 * count answers "how busy is Googlebot" rather than "is this growing". Matching
 * on the user agent is crude and always will be — well-behaved bots announce
 * themselves and the rest don't — but it removes the bulk of the noise.
 */
const BOT_PATTERN =
	/bot|crawler|spider|crawling|slurp|facebookexternalhit|embedly|quora link preview|pinterest|vkshare|w3c_validator|whatsapp|flipboard|tumblr|skypeuripreview|nuzzel|chrome-lighthouse|headlesschrome|curl\/|wget\/|python-requests|okhttp|go-http-client|node-fetch|axios|monitor|uptime|pingdom|gtmetrix|semrush|ahrefs|mj12|dotbot|bytespider|applebot|amazonbot|ccbot/i;

export function isBot(userAgent: string): boolean {
	// No user agent at all is a script, a health check, or something hiding.
	// Either way it isn't someone playing the game.
	return userAgent.trim() === '' || BOT_PATTERN.test(userAgent);
}
