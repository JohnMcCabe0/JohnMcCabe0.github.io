---
layout: list
title: "Random John Stuff"
excerpt: "Dangerous to let me have a website. Excel and VBA notes, and a separate shelf of things built with AI."
---

<header class="list__head">
  <h1>{{ site.title }}</h1>
  <p>{{ site.description }}</p>
</header>

{% assign sections = site.pages | where_exp: "p", "p.section" | sort: "title" %}
{% for s in sections %}
<section aria-labelledby="{{ s.section | slugify }}">
  <h2 id="{{ s.section | slugify }}"><a href="{{ s.url | relative_url }}">{{ s.title }}</a></h2>
  <p>{{ s.excerpt | strip_html }}</p>
  <div class="entries">
  {% for post in site.categories[s.section] %}{% include entry.html post=post %}{% endfor %}
  </div>
</section>
{% endfor %}

<section class="ai-shelf" aria-labelledby="ai">
  <h2 id="ai">Built with AI</h2>
  <p>These aren’t my sole creation. I used an AI for the coding - Handwritten notes on what that entails to follow!</p>
  {% include ai-list.html %}
</section>
