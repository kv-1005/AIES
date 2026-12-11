# Optional AWS Lambda Portability Note

AIES deploys primarily on **Railway**, hosting the Alexa Custom Skill directly via a verified HTTPS endpoint (`POST /api/v1/alexa/request`) on `aies-backend`.

The `alexa-skill/` workspace remains cleanly decoupled from Express so an optional AWS Lambda wrapper can be introduced here in the future if AWS Lambda hosting is ever desired.
