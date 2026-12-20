A Secrets entry's `consumer` gains `web-login`, for the username or password the captain keeps for a website in Settings → Secrets → Signed-in sites, which the task browser types without any crewmate reading it.
A signed-in site's entry (`SavedSignIn`) gains an optional `login`, true while a username and password are kept for it, and the core gains `inf:browser:sign-ins:add-login`, which keeps them.
A view from before reads an entry of that consumer as a key kept for a sign-in, and a site's `login` and the request are unknown to it.
