.PHONY: up down db-setup demo test eval eval-llm

up:            ## start Postgres and the API (needs .env)
	docker compose up --build -d

down:          ## stop and remove the containers
	docker compose down

db-setup:      ## migrate and seed (needs ADMIN_DATABASE_URL, APP_DB_PASSWORD, DEMO_API_KEY_*)
	npm run db:setup

demo:          ## run the example journeys through the gate (needs DATABASE_URL)
	npm run demo

test:          ## unit + integration tests with coverage (needs ADMIN_DATABASE_URL)
	npm run coverage

eval:          ## labelled-corpus evaluation, writes results/
	npm run eval

eval-llm:      ## optional: LLM drafting evaluation (needs ANTHROPIC_API_KEY)
	npm run eval:llm
