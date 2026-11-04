"""`python -m integrate_ui`: the same as the `integrate-ui` command (`serve` by default)."""

import sys

from integrate_ui.cli import main

if __name__ == "__main__":
    sys.exit(main())
