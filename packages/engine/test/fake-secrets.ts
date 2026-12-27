const joined = (...parts: string[]): string => parts.join("");

export const FAKE_STRIPE_KEY = joined("sk_", "live_", "4eC39HqLyjWDarjtT1zdp7dc");
export const FAKE_GITLAB_TOKEN = joined("glpat", "-xY9zA8bC7dE6fG5hI4jK");
export const FAKE_SLACK_WEBHOOK = joined("https://hooks.slack.com/services/", "T00000000/", "B00000000/", "XXXXXXXXXXXXXXXXXXXXXXXX");
