"""Record what the server's nh3-based sanitizers return for a set of inputs.

Run from server/:  PYTHONPATH=. uv run python ../spikes/cf-api/contract/capture_nh3.py
Writes contract/sanitize_cases.json, which the Workers tests compare against.
"""

import json
from importlib.metadata import version
from pathlib import Path

from app.core.sanitize import sanitize_html, strip_html

# (kind, input). "editor" is what the rich-text editor sends; the rest are attacks and odd markup.
INPUTS = [
    # Plain and formatted text from the rich-text editor
    ("editor", "Hello world"),
    ("editor", "<p>Hello <strong>world</strong> &amp; friends</p>"),
    ("editor", "<h2 class='title'>Agenda</h2><ul><li>Talk</li><li>Q&amp;A</li></ul>"),
    ("editor", "<p>Line<br>break</p><hr>"),
    ("editor", "<pre><code>const x = 1 &lt; 2;</code></pre>"),
    ("editor", "<table><thead><tr><th scope='col' colspan='2'>H</th></tr></thead><tbody><tr><td rowspan='2'>c</td></tr></tbody></table>"),
    ("editor", "<blockquote>Quote</blockquote><del>old</del><s>x</s><u>u</u><sub>2</sub><sup>3</sup>"),
    ("editor", "<p><em>em</em> <i>i</i> <b>b</b></p><caption>c</caption>"),
    # Links
    ("link", "<a href='https://example.com' title='t' target='_blank'>link</a>"),
    ("link", "<a href='https://example.com' rel='nofollow'>rel replaced</a>"),
    ("link", "<a href='javascript:alert(1)'>js link</a>"),
    ("link", "<a href='JaVaScRiPt:alert(1)'>mixed case js</a>"),
    ("link", "<a href='  javascript:alert(1)'>leading space js</a>"),
    ("link", "<a href='java&#x09;script:alert(1)'>entity tab js</a>"),
    ("link", "<a href='data:text/html;base64,PHNjcmlwdD4='>data link</a>"),
    ("link", "<a href='vbscript:msgbox(1)'>vbs</a>"),
    ("link", "<a href='mailto:a@example.com'>mail</a>"),
    ("link", "<a href='/relative/path'>relative</a>"),
    ("link", "<a href='//evil.example'>protocol-relative</a>"),
    ("link", "<a onclick='alert(1)' href='https://ok.example'>onclick</a>"),
    # Images
    ("image", "<img src='https://example.com/a.png' alt='a' width='10' height='20' onerror='alert(1)'>"),
    ("image", "<img src='javascript:alert(1)'>"),
    ("image", "<img src=x onerror=alert(1)//>"),
    ("image", "<img src='data:image/png;base64,AAAA'>"),
    # Script and friends
    ("attack", "<script>alert(1)</script>after"),
    ("attack", "<SCRIPT SRC=//evil.example/x.js></SCRIPT>"),
    ("attack", "<style>body{display:none}</style>text"),
    ("attack", "<iframe src='https://evil.example'></iframe>"),
    ("attack", "<object data='x'></object><embed src='x'>"),
    ("attack", "<svg onload=alert(1)><circle r=1></svg>"),
    ("attack", "<math><mi xlink:href='javascript:alert(1)'>x</mi></math>"),
    ("attack", "<form action='https://evil.example'><input name=a><button>go</button></form>"),
    ("attack", "<div style='background:url(javascript:alert(1))'>styled div</div>"),
    ("attack", "<p style='color:red' id='x' data-x='1'>attrs</p>"),
    ("attack", "<p class='a b'>class kept</p>"),
    ("attack", "<base href='https://evil.example'><meta http-equiv='refresh' content='0'>"),
    ("attack", "<link rel=stylesheet href=//evil.example/x.css>"),
    ("attack", "<noscript><p title='</noscript><img src=x onerror=alert(1)>'></noscript>"),
    ("attack", "<template><script>alert(1)</script></template>"),
    ("attack", "<textarea><script>alert(1)</script></textarea>"),
    # Broken and nested markup
    ("broken", "<p>unclosed <b>bold"),
    ("broken", "<<script>script>alert(1)<</script>/script>"),
    ("broken", "<scr<script>ipt>alert(1)</script>"),
    ("broken", "</p>stray close"),
    ("broken", "<!-- comment --><p>after comment</p>"),
    ("broken", "<!--<img src=x onerror=alert(1)>-->"),
    ("broken", "<![CDATA[<script>alert(1)</script>]]>"),
    ("broken", "<p>a < b and c > d</p>"),
    ("broken", "Tom & Jerry \"quotes\" 'apos'"),
    ("broken", "&lt;script&gt;alert(1)&lt;/script&gt;"),
    ("broken", "&#60;script&#62;"),
    ("broken", "<p title=\"a&quot;b\">quote in attr</p>"),
    ("broken", "emoji 🎉 and 日本語"),
    ("broken", "<custom-tag>custom</custom-tag>"),
    ("broken", ""),
]


def main() -> None:
    cases = [{"kind": k, "input": s, "sanitize_html": sanitize_html(s), "strip_html": strip_html(s)} for k, s in INPUTS]
    out = {"nh3_version": version("nh3"), "cases": cases}
    path = Path(__file__).parent / "sanitize_cases.json"
    path.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {len(cases)} cases")


if __name__ == "__main__":
    main()
