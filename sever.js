const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const xss = require('xss-clean');
const mongoSanitize = require('express-mongo-sanitize');
const compression = require('compression');
const morgan = require('morgan');
require('dotenv').config();

const app = express();

// Security middleware
app.use(helmet());
app.use(xss());
app.use(mongoSanitize());
app.use(compression());
app.use(morgan('combined'));

// CORS configuration
app.use(cors({
    origin: ['http://localhost:3000', 'https://yourdomain.com'],
    credentials: true
}));

app.use(express.json({ limit: '10kb' }));

// Rate limiting
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100 // limit each IP to 100 requests per windowMs
});
app.use('/api', limiter);

// Supabase client
const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY // Use service role for backend operations
);

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.status(200).json({ status: 'OK', timestamp: new Date().toISOString() });
});

// ==================== TESTIMONIALS ====================
app.get('/api/testimonials', async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('testimonials')
            .select('*')
            .eq('is_approved', true)
            .order('created_at', { ascending: false });

        if (error) throw error;
        res.status(200).json(data);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/testimonials', async (req, res) => {
    try {
        const { name, title, message, rating } = req.body;

        // Input validation
        if (!name || !title || !message) {
            return res.status(400).json({ error: 'Missing required fields' });
        }

        const { data, error } = await supabase
            .from('testimonials')
            .insert([{ 
                name, 
                title, 
                message, 
                rating: rating || null,
                is_approved: false 
            }])
            .select();

        if (error) throw error;

        // Send email notification
        await sendEmailNotification({
            type: 'testimonial',
            data: { name, title, message }
        });

        res.status(201).json({ 
            message: 'Testimonial submitted successfully and pending approval',
            data: data[0] 
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ==================== CONTACT MESSAGES ====================
app.post('/api/contact', async (req, res) => {
    try {
        const { name, email, subject, message } = req.body;

        // Validation
        if (!name || !email || !subject || !message) {
            return res.status(400).json({ error: 'All fields are required' });
        }

        // Email validation
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
            return res.status(400).json({ error: 'Invalid email format' });
        }

        const { data, error } = await supabase
            .from('contact_messages')
            .insert([{ name, email, subject, message, status: 'unread' }])
            .select();

        if (error) throw error;

        // Send email notification
        await sendEmailNotification({
            type: 'contact',
            data: { name, email, subject, message }
        });

        res.status(201).json({ 
            message: 'Message sent successfully',
            data: data[0] 
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ==================== AI TOOLS ====================
app.get('/api/tools', async (req, res) => {
    try {
        const { category, featured, search } = req.query;
        let query = supabase.from('ai_tools').select('*');

        if (category && category !== 'all') {
            query = query.eq('category', category);
        }

        if (featured === 'true') {
            query = query.eq('featured', true);
        }

        if (search) {
            query = query.ilike('name', `%${search}%`);
        }

        const { data, error } = await query.order('name');

        if (error) throw error;
        res.status(200).json(data);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/tools/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { data, error } = await supabase
            .from('ai_tools')
            .select('*')
            .eq('id', id)
            .single();

        if (error) throw error;
        res.status(200).json(data);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/tools/:id/click', async (req, res) => {
    try {
        const { id } = req.params;

        // Update tool click count
        const { error: updateError } = await supabase.rpc('increment_tool_clicks', { tool_id: id });

        // Log click for analytics
        const { error: insertError } = await supabase
            .from('tool_clicks')
            .insert([{ tool_id: id }]);

        if (updateError || insertError) throw updateError || insertError;

        res.status(200).json({ message: 'Click recorded' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ==================== TOOL SUGGESTIONS ====================
app.post('/api/suggest-tool', async (req, res) => {
    try {
        const { tool_name, tool_url, category, description, email } = req.body;

        if (!tool_name || !tool_url) {
            return res.status(400).json({ error: 'Tool name and URL are required' });
        }

        const { data, error } = await supabase
            .from('tool_suggestions')
            .insert([{
                tool_name,
                tool_url,
                category: category || null,
                description: description || null,
                suggested_by_email: email || null,
                status: 'pending'
            }])
            .select();

        if (error) throw error;

        res.status(201).json({ 
            message: 'Tool suggestion submitted successfully',
            data: data[0] 
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ==================== NEWSLETTER ====================
app.post('/api/newsletter/subscribe', async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return res.status(400).json({ error: 'Email is required' });
        }

        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
            return res.status(400).json({ error: 'Invalid email format' });
        }

        const { data, error } = await supabase
            .from('newsletter_subscribers')
            .insert([{ email }])
            .select()
            .single();

        if (error) {
            if (error.code === '23505') { // Unique violation
                return res.status(400).json({ error: 'Email already subscribed' });
            }
            throw error;
        }

        res.status(201).json({ 
            message: 'Successfully subscribed to newsletter',
            data 
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/newsletter/unsubscribe', async (req, res) => {
    try {
        const { email } = req.body;

        const { error } = await supabase
            .from('newsletter_subscribers')
            .update({ subscribed: false })
            .eq('email', email);

        if (error) throw error;

        res.status(200).json({ message: 'Successfully unsubscribed' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ==================== ANALYTICS ====================
app.post('/api/analytics/page-visit', async (req, res) => {
    try {
        const { page, referrer, userAgent } = req.body;
        const ip = req.ip || req.connection.remoteAddress;

        const { error } = await supabase
            .from('page_visits')
            .insert([{
                page,
                referrer,
                user_agent: userAgent,
                ip_address: ip
            }]);

        if (error) throw error;

        res.status(200).json({ message: 'Visit recorded' });
    } catch (error) {
        // Don't send error response to client for analytics
        console.error('Analytics error:', error);
        res.status(200).json({ message: 'Analytics recorded' });
    }
});

// ==================== EMAIL NOTIFICATION FUNCTION ====================
async function sendEmailNotification({ type, data }) {
    // You can integrate with email services like SendGrid, AWS SES, etc.
    console.log(`Email notification for ${type}:`, data);
    
    // Example with SendGrid
    /*
    const sgMail = require('@sendgrid/mail');
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    
    const msg = {
        to: 'admin@yourdomain.com',
        from: 'noreply@yourdomain.com',
        subject: `New ${type} submission`,
        text: JSON.stringify(data, null, 2),
        html: `<pre>${JSON.stringify(data, null, 2)}</pre>`,
    };
    
    await sgMail.send(msg);
    */
}

// ==================== ERROR HANDLING MIDDLEWARE ====================
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({ error: 'Something went wrong!' });
});

// 404 handler
app.use('*', (req, res) => {
    res.status(404).json({ error: 'Route not found' });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});