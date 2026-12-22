# Shopify consumes the JSON schema separately from the section markup.
require "json"
require "liquid"

source, schema, rest = File.read("examples/shopify/fair-tickets.liquid").split(/{% (?:end)?schema %}/)
raise "Expected a single section schema" unless rest && rest.strip.empty?
spec = JSON.parse(schema)
raise "Missing editor preset" unless spec.fetch("presets").first.fetch("name") == spec.fetch("name")
defaults = spec.fetch("settings").to_h { |s| [s.fetch("id"), s.fetch("default", "")] }
raise "Unexpected controls" unless defaults.keys.sort == %w[event layout limit locale title]

def render(source, settings, editing = false)
  context = { "section" => { "settings" => settings }, "request" => { "design_mode" => editing } }
  Liquid::Template.parse(source, error_mode: :strict).render!(
    context, strict_variables: true, strict_filters: true
  ).strip
end

raise "Unconfigured section visible" unless render(source, defaults).empty?
raise "Missing setup hint" unless render(source, defaults, true).include?("hostname")
source = source.sub("tickets.example.invalid", "tickets.example")
puts JSON.generate(JSON.parse(ENV.fetch("TEST_CASES")).transform_values { |settings| render(source, defaults.merge(settings)) })
