# 03_finish — finish any job still running

Status: implemented  
Parent workflow: `../../CONTEXT.md`

## One job

Call `check_discovery` until a result says "Every job is finished".

## Process

1. Skip this stage when `02_find` already said every job is finished.
2. Call `check_discovery` with no arguments; it advances every job of the run.
3. At most five calls. If a job is still running after that, report it as
   running: the cron finishes it in the background.

## Check

"Every job is finished", or five calls made.
