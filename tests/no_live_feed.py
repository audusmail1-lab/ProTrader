"""Keep live Deriv prices out of browser tests that draw their own practice chart.

Those tests replace S.candles with made-up bars and pin the price scale. When
the container can reach Deriv (it can since api.derivws.com was allowed), the
real feed lands about a second later, swaps in a thousand live bars and moves
the scale mid-test, so pixel-to-price checks fail for reasons that have
nothing to do with the app. This answers Deriv's socket locally and stays
silent: the page sees a connected feed that never sends a bar.
"""
import re

DERIV_SOCKET = re.compile(r"^wss?://[^/]*deriv(ws)?\.com/")


def no_live_feed(context):
    """Call on a Playwright BrowserContext before the first page opens."""
    context.route_web_socket(DERIV_SOCKET, lambda ws: None)
    return context
