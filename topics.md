---
layout: list
title: "Topics"
permalink: /topics
excerpt: "My notes, grouped by topic."
---

<header class="list__head">
  <h1>Topics</h1>
  <p>My notes, grouped by what they’re about.</p>
</header>

{% assign topics = site.categories | sort %}
{% for t in topics %}
<section aria-labelledby="{{ t[0] | slugify }}">
  <h2 id="{{ t[0] | slugify }}">{{ t[0] }}</h2>
  <ul class="topic">
  {% for post in t[1] %}
    <li><a href="{{ post.url | relative_url }}">{{ post.title }}</a> <span class="entry__meta">{{ post.date | date: "%-d %B %Y" }}</span></li>
  {% endfor %}
  </ul>
</section>
{% endfor %}
