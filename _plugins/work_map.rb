# Builds the data behind the /work/ page.
#
# Reads _data/work_map.yml and the scholar bibliography, checks that every id, tag,
# field name and year is valid (stopping the build with a list of problems if not),
# then:
#   • writes /assets/json/work_map.json for the interactive views, and
#   • exposes the same resolved data to Liquid as site.data["work_map_resolved"].
require 'json'
require 'set'
require 'bibtex'

module WorkMap
  KINDS = %w[work education internship fellowship].freeze
  CONFERENCE_KINDS = ['talk', 'invited talk', 'keynote', 'poster', 'booth', 'pitch', 'organizer', 'attendance'].freeze
  ALLOWED_KEYS = {
    'institution'  => %w[id name short location lat lon logo url],
    'position'     => %w[id title short institution group group_url start end kind projects],
    'project'      => %w[id title short institution start end summary tags publications collaborators exclude_collaborators collaborator_institutions funding links],
    'collaborator' => %w[id name institution role url],
    'phase'        => %w[id title summary positions projects],
    'conference'   => %w[id name short date end location lat lon kind title abstract projects phase url],
    'tree_theme'   => %w[id name groups],
    'tree_branch'  => %w[id name short parent theme side projects],
  }.freeze

  class Generator < Jekyll::Generator
    safe true
    priority :high

    def generate(site)
      data = site.data['work_map']
      return unless data

      @site = site
      @errors = []
      @warnings = []

      bib = load_bibliography
      topics, tag_category = resolve_topics(data['topics'] || [])
      institutions = resolve_institutions(data['institutions'] || [])
      collaborators = resolve_collaborators(data['collaborators'] || [], institutions)
      positions, projects = resolve_positions_and_projects(data, institutions, tag_category, collaborators, bib)
      publications = resolve_publications(projects, bib)
      people = resolve_people(collaborators, projects, publications)
      phases = resolve_phases(data['phases'] || [], positions, projects, publications)
      conferences = resolve_conferences(data['conferences'] || [], projects, phases)
      research_tree = resolve_research_tree(data['research_tree'], topics, projects)
      unused = tag_category.keys - projects.flat_map { |p| p['tags'] }
      warn("topics: no project uses #{unused.map { |t| "'#{t}'" }.join(', ')}") if unused.any?

      report!

      resolved = {
        'phases' => phases,
        'topics' => topics,
        'institutions' => institutions.values,
        'positions' => positions,
        'projects' => projects,
        'publications' => publications,
        'people' => people,
        'conferences' => conferences,
        'research_tree' => research_tree,
      }
      site.data['work_map_resolved'] = resolved
      write_json(resolved)
    end

    private

    # ---------------------------------------------------------------- helpers

    def error(msg) = @errors << msg
    def warn(msg) = @warnings << msg

    def check_keys(item, kind, label)
      return error("#{label}: expected a mapping, got #{item.inspect}") unless item.is_a?(Hash)

      unknown = item.keys.map(&:to_s) - ALLOWED_KEYS[kind]
      error("#{label}: unknown field(s) #{unknown.join(', ')} (allowed: #{ALLOWED_KEYS[kind].join(', ')})") if unknown.any?
    end

    def check_id(item, seen, label)
      id = item['id'].to_s
      if id.empty?
        error("#{label}: missing id")
      elsif id !~ /\A[a-z0-9][a-z0-9_-]*\z/
        error("#{label}: id '#{id}' must be lowercase letters, digits, - or _")
      elsif seen.include?(id)
        error("#{label}: duplicate id '#{id}'")
      end
      seen << id
      id
    end

    # Returns an integer year, "present" or nil.
    def normalize_date(value, edge, label)
      case value.to_s.strip
      when '' then error("#{label}: missing #{edge} year"); nil
      when 'present' then edge == :end ? 'present' : (error("#{label}: start can't be 'present'"); nil)
      when /\A(\d{4})\z/ then $1.to_i
      else error("#{label}: #{edge} '#{value}' should be a year (YYYY) or present"); nil
      end
    end

    def name_key(last, first)
      "#{strip_tex(last).downcase.strip}|#{strip_tex(first).strip[0].to_s.downcase}"
    end

    # Minimal LaTeX → HTML/Unicode for titles and names.
    def strip_tex(text)
      s = text.to_s.dup
      s.gsub!(/\\\(\s*_\\?\{(.+?)\\?\}\s*\\\)/) { "<sub>#{Regexp.last_match(1)}</sub>" }
      s.gsub!(/\\\(\s*_(\w)\s*\\\)/) { "<sub>#{Regexp.last_match(1)}</sub>" }
      s.gsub!('{\textendash}', '–')
      s.gsub!('\textendash', '–')
      s.gsub!('--', '–')
      s.gsub!('\&', '&')
      s.gsub!('\ ', ' ')
      s.delete!('{}')
      s.gsub(/\s+/, ' ').strip
    end

    # ------------------------------------------------------------- sections

    def load_bibliography
      scholar = @site.config['scholar'] || {}
      path = File.join(@site.source, scholar['source'].to_s, scholar['bibliography'].to_s)
      BibTeX.open(path)
    rescue StandardError => e
      error("could not read bibliography #{path}: #{e.message}")
      BibTeX::Bibliography.new
    end

    # topics: categories → groups → tags. Each tag belongs to exactly one group.
    def resolve_topics(raw)
      tag_category = {}
      topics = Array(raw).map do |cat|
        category = cat.is_a?(Hash) ? cat['category'].to_s : ''
        error('topics: a category is missing its name (category:)') if category.empty?
        error("topics: #{category}: list tags under groups:, not tags:") if cat.is_a?(Hash) && cat.key?('tags')
        groups = Array(cat.is_a?(Hash) ? cat['groups'] : nil).map do |grp|
          name = grp.is_a?(Hash) ? grp['name'].to_s : ''
          error("topics: #{category}: a group is missing its name") if name.empty?
          tags = Array(grp.is_a?(Hash) ? grp['tags'] : nil).map(&:to_s)
          error("topics: #{category} › #{name}: no tags") if tags.empty?
          tags.each do |tag|
            error("topics: tag '#{tag}' is listed twice (#{tag_category[tag]} and #{category})") if tag_category[tag]
            tag_category[tag] = category
          end
          { 'name' => name, 'tags' => tags }
        end
        error("topics: #{category}: no groups") if groups.empty?
        { 'category' => category, 'groups' => groups, 'tags' => groups.flat_map { |g| g['tags'] } }
      end
      error('topics: no topics defined') if topics.empty?
      [topics, tag_category]
    end

    def resolve_institutions(raw)
      seen = Set.new
      raw.each_with_object({}) do |inst, out|
        label = "institution '#{inst.is_a?(Hash) ? inst['id'] : inst}'"
        check_keys(inst, 'institution', label)
        next unless inst.is_a?(Hash)

        id = check_id(inst, seen, label)
        error("#{label}: lat/lon must be numbers") unless inst['lat'].is_a?(Numeric) && inst['lon'].is_a?(Numeric)
        logo = inst['logo'] && "#{@site.baseurl}/assets/img/#{inst['logo']}"
        out[id] = inst.slice('id', 'name', 'location', 'lat', 'lon', 'url').merge('short' => inst['short'] || inst['name'], 'logo' => logo)
      end
    end

    def resolve_collaborators(raw, institutions)
      seen = Set.new
      raw.each_with_object({}) do |person, out|
        label = "collaborator '#{person.is_a?(Hash) ? (person['id'] || person['name']) : person}'"
        check_keys(person, 'collaborator', label)
        next unless person.is_a?(Hash)

        id = check_id(person, seen, label)
        last, first = person['name'].to_s.split(',', 2).map(&:strip)
        error("#{label}: name should be 'Last, First'") if last.to_s.empty? || first.to_s.empty?
        if person['institution'] && !institutions.key?(person['institution'])
          error("#{label}: unknown institution '#{person['institution']}'")
        end
        out[id] = {
          'id' => id,
          'name' => "#{first} #{last}",
          'institution' => person['institution'],
          'role' => person['role'],
          'url' => person['url'],
          'key' => name_key(last.to_s, first.to_s),
        }
      end
    end

    def resolve_positions_and_projects(data, institutions, tag_category, collaborators, bib)
      position_ids = Set.new
      project_ids = Set.new
      positions = []
      projects = []

      Array(data['positions']).each do |pos|
        label = "position '#{pos.is_a?(Hash) ? pos['id'] : pos}'"
        check_keys(pos, 'position', label)
        next unless pos.is_a?(Hash)

        id = check_id(pos, position_ids, label)
        error("#{label}: unknown institution '#{pos['institution']}'") unless institutions.key?(pos['institution'])
        error("#{label}: kind must be one of #{KINDS.join(', ')}") unless KINDS.include?(pos['kind'].to_s)
        positions << {
          'id' => id,
          'title' => pos['title'],
          'short' => pos['short'],
          'institution' => pos['institution'],
          'group' => pos['group'],
          'group_url' => pos['group_url'],
          'kind' => pos['kind'],
          'start' => normalize_date(pos['start'], :start, label),
          'end' => normalize_date(pos['end'], :end, label),
        }
        Array(pos['projects']).each do |proj|
          projects << resolve_project(proj, id, pos['institution'], project_ids, institutions, tag_category, collaborators, bib)
        end
      end

      Array(data['independent_projects']).each do |proj|
        projects << resolve_project(proj, nil, nil, project_ids, institutions, tag_category, collaborators, bib)
      end

      # Newest first: latest end ("present" counts as latest), then the longer project (earlier start), then title.
      sorted = projects.compact.sort_by do |p|
        last = p['end'] == 'present' ? 9999 : p['end'].to_i
        [-last, p['start'].to_i, p['title'].to_s]
      end
      [positions, sorted]
    end

    def resolve_project(proj, position_id, default_institution, seen, institutions, tag_category, collaborators, bib)
      label = "project '#{proj.is_a?(Hash) ? proj['id'] : proj}'"
      check_keys(proj, 'project', label)
      return nil unless proj.is_a?(Hash)

      id = check_id(proj, seen, label)
      institution = proj['institution'] || default_institution
      if proj['institution'] && !institutions.key?(proj['institution'])
        error("#{label}: unknown institution '#{proj['institution']}'")
      end

      tags = Array(proj['tags']).map(&:to_s)
      warn("#{label}: no tags, so it won't appear in the topic map") if tags.empty?
      tags.each { |t| error("#{label}: tag '#{t}' isn't listed under topics") unless tag_category.key?(t) }

      pubs = Array(proj['publications']).map(&:to_s)
      pubs.each { |k| error("#{label}: publication '#{k}' isn't in papers.bib") if bib[k].nil? }

      explicit = Array(proj['collaborators']).map(&:to_s)
      explicit.each do |cid|
        if !collaborators.key?(cid)
          error("#{label}: unknown collaborator '#{cid}'")
        elsif collaborators[cid]['role'].to_s.empty?
          error("#{label}: collaborator '#{cid}' is listed but has no role (non-co-authors need a role to be shown)")
        end
      end

      excluded = Array(proj['exclude_collaborators']).map(&:to_s)
      excluded.each { |cid| error("#{label}: exclude_collaborators lists unknown collaborator '#{cid}'") unless collaborators.key?(cid) }

      partner_insts = Array(proj['collaborator_institutions']).map(&:to_s)
      partner_insts.each do |iid|
        if !institutions.key?(iid)
          error("#{label}: collaborator_institutions lists unknown institution '#{iid}' (add it under institutions first)")
        elsif iid == institution
          warn("#{label}: collaborator_institutions includes the project's own institution '#{iid}'; it's already on the map")
        end
      end
      warn("#{label}: collaborator_institutions has duplicates") if partner_insts.uniq.size != partner_insts.size

      {
        'id' => id,
        'title' => proj['title'],
        'short' => proj['short'] || proj['title'],
        'position' => position_id,
        'institution' => institution,
        'start' => normalize_date(proj['start'], :start, label),
        'end' => normalize_date(proj['end'], :end, label),
        'summary' => proj['summary'],
        'tags' => tags,
        'categories' => tags.map { |t| tag_category[t] }.compact.uniq,
        'publications' => pubs,
        'collaborators' => explicit,
        'exclude_collaborators' => excluded,
        'collaborator_institutions' => partner_insts.uniq,
        'funding' => proj['funding'],
        'links' => Array(proj['links']),
      }
    end

    def resolve_publications(projects, bib)
      scholar = @site.config['scholar'] || {}
      self_last = Array(scholar['last_name']).map(&:to_s)
      self_first = Array(scholar['first_name']).map(&:to_s)

      keys = projects.flat_map { |p| p['publications'] }.uniq
      keys.each_with_object({}) do |key, out|
        entry = bib[key]
        next unless entry

        doi = entry[:doi].to_s
        url = [entry[:website], entry[:url]].map(&:to_s).find { |u| !u.empty? } || (doi.empty? ? nil : "https://doi.org/#{doi}")
        venue =
          case entry.type
          when :article then entry[:journal].to_s
          when :phdthesis then 'PhD thesis'
          else entry[:archiveprefix].to_s.empty? ? entry[:publisher].to_s : entry[:archiveprefix].to_s
          end
        authors = Array(entry.author).map do |n|
          first = strip_tex(n.first)
          last = strip_tex([n.prefix, n.last, n.suffix].compact.join(' '))
          {
            'name' => "#{first} #{last}".strip,
            'self' => self_last.include?(strip_tex(n.last)) && self_first.include?(first),
            'key' => name_key(n.last.to_s, n.first.to_s),
          }
        end
        preview = entry[:preview].to_s
        out[key] = {
          'key' => key,
          'title' => strip_tex(entry[:title]),
          'venue' => strip_tex(venue),
          'year' => entry[:year].to_s.to_i,
          'authors' => authors,
          'url' => url,
          'preview' => preview.empty? ? nil : "#{@site.baseurl}/assets/img/publication_preview/#{preview}",
        }
      end
    end

    # Phases are the animation steps. Each position and independent project is
    # assigned to exactly one; a position's projects follow their position.
    def resolve_phases(raw, positions, projects, publications)
      seen = Set.new
      pos_by_id = positions.to_h { |p| [p['id'], p] }
      proj_by_id = projects.to_h { |p| [p['id'], p] }

      phases = raw.map do |ph|
        label = "phase '#{ph.is_a?(Hash) ? ph['id'] : ph}'"
        check_keys(ph, 'phase', label)
        next unless ph.is_a?(Hash)

        id = check_id(ph, seen, label)
        error("#{label}: missing title") if ph['title'].to_s.empty?
        error("#{label}: id is also a project id; pick a different one (both are used in page links)") if proj_by_id.key?(id)
        pos_ids = Array(ph['positions']).map(&:to_s)
        extra_ids = Array(ph['projects']).map(&:to_s)
        error("#{label}: no positions") if pos_ids.empty?

        pos_ids.each do |pid|
          pos = pos_by_id[pid]
          next error("#{label}: unknown position '#{pid}'") unless pos
          next error("position '#{pid}' is in phases '#{pos['phase']}' and '#{id}'") if pos['phase']

          pos['phase'] = id
        end
        extra_ids.each do |jid|
          proj = proj_by_id[jid]
          next error("#{label}: unknown project '#{jid}'") unless proj
          next error("#{label}: project '#{jid}' belongs to a position; list only independent projects here") if proj['position']
          next error("project '#{jid}' is in phases '#{proj['phase']}' and '#{id}'") if proj['phase']

          proj['phase'] = id
        end

        members = pos_ids.filter_map { |pid| pos_by_id[pid] }
        starts = members.map { |p| p['start'] }.grep(Integer)
        ends = members.map { |p| p['end'] }
        { 'id' => id, 'title' => ph['title'], 'summary' => ph['summary'],
          'start' => starts.min, 'end' => ends.include?('present') ? 'present' : ends.grep(Integer).max }
      end.compact

      positions.each { |p| error("position '#{p['id']}' isn't in any phase") unless p['phase'] }
      projects.each do |proj|
        proj['phase'] ||= pos_by_id.dig(proj['position'], 'phase') if proj['position']
        error("independent project '#{proj['id']}' isn't in any phase") unless proj['phase']
      end
      error('phases: none defined') if phases.empty?

      # Counts for the caption.
      phases.each do |ph|
        mine = projects.select { |p| p['phase'] == ph['id'] }
        pubs = mine.flat_map { |p| p['publications'] }.uniq
        ph['counts'] = {
          'positions' => positions.count { |p| p['phase'] == ph['id'] },
          'projects' => mine.size,
          'publications' => pubs.size,
          'people' => mine.flat_map { |p| p['people'] }.uniq.size,
        }
      end
      phases
    end

    # Conferences: talks and posters, shown on the map in their phase. The phase comes from `phase`,
    # else the first linked project's, else the latest phase whose years include the date.
    def resolve_conferences(raw, projects, phases)
      seen = Set.new
      proj_by_id = projects.to_h { |p| [p['id'], p] }
      phase_ids = phases.map { |ph| ph['id'] }
      list = raw.filter_map do |conf|
        label = "conference '#{conf.is_a?(Hash) ? conf['id'] : conf}'"
        check_keys(conf, 'conference', label)
        next unless conf.is_a?(Hash)

        id = check_id(conf, seen, label)
        error("#{label}: missing name") if conf['name'].to_s.empty?
        error("#{label}: lat/lon must be numbers") unless conf['lat'].is_a?(Numeric) && conf['lon'].is_a?(Numeric)
        date = conf_date(conf['date'], label, 'date')
        finish = conf['end'] && conf_date(conf['end'], label, 'end')
        error("#{label}: end is before date") if date && finish && finish < date
        kind = conf['kind'].to_s
        error("#{label}: kind '#{kind}' should be one of #{CONFERENCE_KINDS.join(', ')}") unless CONFERENCE_KINDS.include?(kind)
        linked = Array(conf['projects']).map(&:to_s)
        # A project that isn't in the file yet: warn and leave the link out, so the build still runs.
        missing = linked.reject { |pid| proj_by_id.key?(pid) }
        warn("#{label}: no project '#{missing.join("', '")}' yet; not linked") if missing.any?
        linked -= missing
        phase = conf['phase']&.to_s
        error("#{label}: unknown phase '#{phase}'") if phase && !phase_ids.include?(phase)
        phase ||= linked.filter_map { |pid| proj_by_id.dig(pid, 'phase') }.first
        if !phase && date
          year = date[0, 4].to_i
          phase = phases.reverse.find { |ph| ph['start'].to_i <= year && (ph['end'] == 'present' || year <= ph['end'].to_i) }&.dig('id')
          error("#{label}: no phase covers #{year}; add phase:") unless phase
        end
        conf.slice('id', 'name', 'location', 'lat', 'lon', 'kind', 'url', 'abstract')
            .merge('short' => conf['short'] || conf['name'], 'title' => conf['title'] && strip_tex(conf['title']),
                   'date' => date, 'end' => finish, 'projects' => linked, 'phase' => phase)
      end
      list.sort_by! { |c| c['date'].to_s }
      phases.each { |ph| ph['counts']['conferences'] = list.count { |c| c['phase'] == ph['id'] } }
      list
    end

    # The Research tree tab: two themes (each a set of topic groups) and branches (lines of work).
    # A branch with a parent is that line of work plus one more topic; parents come first.
    # Every project sits on at most one branch; the build warns about any left off the tree.
    def resolve_research_tree(raw, topics, projects)
      return nil if raw.nil?
      unless raw.is_a?(Hash)
        error('research_tree: expected a mapping with themes: and branches:')
        return nil
      end

      unknown = raw.keys.map(&:to_s) - %w[themes branches branch_labels]
      error("research_tree: unknown field(s) #{unknown.join(', ')} (allowed: themes, branches, branch_labels)") if unknown.any?
      labels = (raw['branch_labels'] || 'column').to_s
      error("research_tree: branch_labels must be column or along, not '#{labels}'") unless %w[column along].include?(labels)
      group_names = topics.flat_map { |t| t['groups'].map { |g| g['name'] } }
      proj_ids = projects.to_set { |p| p['id'] }

      seen = Set.new
      grouped = {}
      themes = Array(raw['themes']).filter_map do |th|
        label = "research_tree theme '#{th.is_a?(Hash) ? th['id'] : th}'"
        check_keys(th, 'tree_theme', label)
        next unless th.is_a?(Hash)

        id = check_id(th, seen, label)
        error("#{label}: missing name") if th['name'].to_s.empty?
        groups = Array(th['groups']).map(&:to_s)
        error("#{label}: no groups") if groups.empty?
        groups.each do |g|
          next error("#{label}: unknown topic group '#{g}'") unless group_names.include?(g)
          next error("research_tree: topic group '#{g}' is in themes '#{grouped[g]}' and '#{id}'") if grouped[g]

          grouped[g] = id
        end
        { 'id' => id, 'name' => th['name'], 'groups' => groups }
      end
      error('research_tree: expected two themes') unless themes.size == 2

      seen = Set.new
      placed = {}
      branches = Array(raw['branches']).filter_map do |br|
        label = "research_tree branch '#{br.is_a?(Hash) ? br['id'] : br}'"
        check_keys(br, 'tree_branch', label)
        next unless br.is_a?(Hash)

        parent = br['parent']&.to_s
        error("#{label}: parent '#{parent}' must be a branch listed above it") if parent && !seen.include?(parent)
        id = check_id(br, seen, label)
        error("#{label}: missing name") if br['name'].to_s.empty?
        theme = br['theme']&.to_s
        error("#{label}: theme '#{theme}' isn't one of the themes (#{themes.map { |t| t['id'] }.join(', ')})") if theme && themes.none? { |t| t['id'] == theme }
        side = br['side']&.to_s
        error("#{label}: side must be left or right") if side && !%w[left right].include?(side)
        error("#{label}: side is only for a branch with a parent") if side && !parent
        ids = Array(br['projects']).map(&:to_s)
        error("#{label}: no projects") if ids.empty?
        ids.each do |pid|
          next error("#{label}: unknown project '#{pid}'") unless proj_ids.include?(pid)
          next error("research_tree: project '#{pid}' is on branches '#{placed[pid]}' and '#{id}'") if placed[pid]

          placed[pid] = id
        end
        { 'id' => id, 'name' => br['name'], 'short' => br['short'] || br['name'], 'parent' => parent, 'theme' => theme, 'side' => side, 'projects' => ids }.compact
      end
      left = proj_ids.to_a - placed.keys
      warn("research_tree: #{left.map { |p| "'#{p}'" }.join(', ')} #{left.size == 1 ? "isn't" : "aren't"} on any branch, so the Research tree leaves #{left.size == 1 ? 'it' : 'them'} out") if left.any?
      { 'themes' => themes, 'branches' => branches, 'branch_labels' => labels }
    end

    # YYYY, YYYY-MM or YYYY-MM-DD (YAML may hand over a Date) → the same string.
    def conf_date(value, label, field)
      s = value.respond_to?(:strftime) ? value.strftime('%Y-%m-%d') : value.to_s.strip
      return s if s.match?(/\A\d{4}(-\d{2}){0,2}\z/)

      error("#{label}: #{field} '#{value}' should be YYYY, YYYY-MM or YYYY-MM-DD")
      nil
    end

    # People shown: co-authors of a linked paper, or anyone with a role.
    def resolve_people(collaborators, projects, publications)
      by_key = collaborators.values.group_by { |c| c['key'] }
      people = {}
      collaborators.each_value do |c|
        people[c['id']] = c.reject { |k, _| k == 'key' }.merge('publications' => [], 'projects' => [])
      end

      publications.each_value do |pub|
        pub['authors'].each do |a|
          match = by_key[a.delete('key')]&.first
          next unless match && !a['self']

          a['person'] = match['id']
          people[match['id']]['publications'] |= [pub['key']]
        end
      end

      projects.each do |proj|
        # exclude_collaborators: co-authors of a linked paper who didn't work on this project.
        coauthors = proj['publications'].flat_map { |k| publications.dig(k, 'authors').to_a.map { |a| a['person'] } }.compact - proj['exclude_collaborators']
        ids = proj['collaborators'] + coauthors
        proj['people'] = ids.uniq

        # Keep collaborator_institutions in step with the papers: flag co-authors' institutions that aren't listed.
        missing = coauthors.map { |pid| people.dig(pid, 'institution') }.compact.uniq - proj['collaborator_institutions'] - [proj['institution']]
        if missing.any?
          warn("project '#{proj['id']}': co-authors are at #{missing.join(', ')}, which #{missing.size == 1 ? "isn't" : "aren't"} in its collaborator_institutions")
        end
        proj.delete('collaborators')
        proj.delete('exclude_collaborators')
        proj['people'].each { |pid| people[pid]['projects'] |= [proj['id']] if people[pid] }
      end

      people.values.select do |p|
        keep = p['publications'].any? || !p['role'].to_s.empty?
        warn("collaborator '#{p['id']}' isn't a co-author of any linked paper and has no role, so they're hidden") unless keep
        keep
      end
    end

    # --------------------------------------------------------------- output

    def report!
      @warnings.each { |w| Jekyll.logger.warn 'Work map:', w }
      return if @errors.empty?

      raise Jekyll::Errors::FatalException,
            "_data/work_map.yml has #{@errors.size} problem(s):\n  - #{@errors.join("\n  - ")}"
    end

    def write_json(resolved)
      page = Jekyll::PageWithoutAFile.new(@site, @site.source, 'assets/json', 'work_map.json')
      page.content = JSON.pretty_generate(resolved)
      page.data['layout'] = nil
      page.data['sitemap'] = false
      page.data['render_with_liquid'] = false
      @site.pages << page
    end
  end
end
